import { describe, it, expect } from 'vitest';
import {
  gameEventSchema, gameStats, seasonStats, rankBy, metricAttempts, toCsv, seasonStatsCsv, gameLogCsv, boxScoreCsv, notesCsv,
  points, type GameEvent, type GameEventType, type GameInput,
} from '../src/index.ts';

const settings = { periods: 4, periodMinutes: 8, overtimeMinutes: 4, foulLimit: 5 };
const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const C = '00000000-0000-4000-8000-00000000000c';
let n = 0;
const uuid = () => `00000000-0000-4000-9000-${String(++n).padStart(12, '0')}`;

function ev(gameId: string, type: GameEventType, playerId: string | null, extra: Partial<GameEvent> = {}): GameEvent {
  return gameEventSchema.parse({ id: uuid(), gameId, type, playerId, period: 1, clockMs: 400000, recordedAt: new Date(1_800_000_000_000 + n).toISOString(), ...extra });
}

function game(day: number, status: GameInput['status'], events: (gid: string) => GameEvent[], roster = [A, B, C]): GameInput {
  const id = uuid();
  return {
    id, scheduledAt: `2026-11-${String(day).padStart(2, '0')}T18:00:00.000Z`, opponent: `Opp ${day}`, homeAway: 'home', location: null, status,
    settings, clock: { period: 4, clockMs: 0, running: false, anchorAt: 0 }, events: events(id),
    roster: roster.map((p, i) => ({ playerId: p, starter: i < 2, jerseyNumber: String(i + 1), minutesOverrideMs: null })),
  };
}

// Game 1 (W 6–2): A 2PT + 3PT, B FT miss + FT made + TO, C dressed but did not play. Team TO unattributed.
const g1 = game(1, 'final', (id) => [
  ev(id, 'SUB_IN', A, { clockMs: 480000 }), ev(id, 'SUB_IN', B, { clockMs: 480000 }),
  ev(id, 'FG2_MADE', A), ev(id, 'FG3_MADE', A), ev(id, 'FT_MISS', B), ev(id, 'FT_MADE', B), ev(id, 'TOV', B, { turnoverType: 'bad_pass' }),
  ev(id, 'TOV', null, { turnoverType: 'shot_clock' }), ev(id, 'OPP_SCORE', null, { value: 2, period: 2 }),
]);
// Game 2 (L 3–4): A 3PT miss ×2 (0/2), B 3PT made, overtime point for opponent, voided A points.
const g2 = game(3, 'final', (id) => {
  const voided = ev(id, 'FG2_MADE', A);
  return [
    ev(id, 'SUB_IN', A, { clockMs: 480000 }), ev(id, 'SUB_IN', B, { clockMs: 480000 }),
    ev(id, 'FG3_MISS', A), ev(id, 'FG3_MISS', A), ev(id, 'FG3_MADE', B),
    { ...voided, voidedAt: '2026-11-03T18:10:00.000Z', voidReason: 'undo' },
    ev(id, 'OPP_SCORE', null, { value: 3 }), ev(id, 'OPP_SCORE', null, { value: 1, period: 5, clockMs: 100000 }),
  ];
});
// Live game: must not count.
const g3 = game(5, 'live', (id) => [ev(id, 'FG3_MADE', C), ev(id, 'FG3_MADE', C)]);

describe('gameStats', () => {
  it('derives score, result, periods and who played', () => {
    const s = gameStats(g1);
    expect([s.ourScore, s.oppScore, s.result]).toEqual([6, 2, 'W']);
    expect(s.periods.map((p) => [p.period, p.us, p.opp])).toEqual([[1, 6, 0], [2, 0, 2], [3, 0, 0], [4, 0, 0]]);
    expect(s.periods.reduce((t, p) => t + p.us, 0)).toBe(points(s.team));
    expect(s.players.find((p) => p.playerId === C)!.played).toBe(false);
    expect(s.players.find((p) => p.playerId === A)!.minutesMs).toBe(32 * 60000); // on court for the whole game
  });
  it('includes overtime only when it was played', () => {
    expect(gameStats(g2).periods.map((p) => p.period)).toEqual([1, 2, 3, 4, 5]);
    expect(gameStats(g1).periods.map((p) => p.period)).toEqual([1, 2, 3, 4]);
  });
  it('applies manual minutes corrections', () => {
    const s = gameStats({ ...g1, roster: g1.roster.map((r) => (r.playerId === A ? { ...r, minutesOverrideMs: 600000 } : r)) });
    expect(s.players.find((p) => p.playerId === A)!.minutesMs).toBe(600000);
  });
});

describe('seasonStats', () => {
  const season = seasonStats([g3, g2, g1].map(gameStats));
  const pA = season.players.find((p) => p.playerId === A)!;
  const pB = season.players.find((p) => p.playerId === B)!;

  it('counts final games only, oldest first', () => {
    expect(season.games.map((g) => g.opponent)).toEqual(['Opp 1', 'Opp 3']);
    expect(season.players.find((p) => p.playerId === C)).toBeUndefined(); // only played in the live game / DNP
  });
  it('record, win %, points for/against', () => {
    expect(season.record).toEqual({ w: 1, l: 1, t: 0 });
    expect(season.winPct).toBe(0.5);
    expect([season.pointsFor, season.pointsAgainst, season.ppg, season.oppPpg]).toEqual([9, 6, 4.5, 3]);
  });
  it('season totals update correctly and ignore voided events', () => {
    expect(points(pA.totals)).toBe(5);
    expect(pA.games).toBe(2);
    expect(pA.perGame.pts).toBe(2.5);
    expect(points(season.team.totals)).toBe(9);
  });
  it('season percentages come from aggregate makes/attempts, never averaged', () => {
    // A: game 1 2/2 FG (100%), game 2 0/2 FG (0%) → 2/4 = 50% (average of game % would also be 50, so check 3P):
    // A 3P: 1/1 then 0/2 → 1/3 = 33.3% (average of game percentages would be 50%).
    expect(pA.fg3Pct).toBeCloseTo(1 / 3);
    expect(pA.fgPct).toBe(0.5);
    expect(pB.ftPct).toBe(0.5);
  });
  it('turnovers count once for the player and once in the team total; unattributed stays separate', () => {
    expect(pB.totals.tov).toBe(1);
    expect(season.unattributed.tov).toBe(1);
    expect(season.team.totals.tov).toBe(2);
    expect(season.team.totals.tovByType.bad_pass).toBe(1);
    expect(season.team.totals.tovByType.shot_clock).toBe(1);
  });
  it('period totals across the season, with sample size per period', () => {
    const ot = season.periods.find((p) => p.period === 5)!;
    expect(ot).toEqual({ period: 5, us: 0, opp: 1, games: 1 });
    expect(season.periods.find((p) => p.period === 1)!.games).toBe(2);
  });
  it('game log per player', () => {
    expect(pA.gameLog.map((e) => [e.opponent, e.result, points(e.line)])).toEqual([['Opp 1', 'W', 5], ['Opp 3', 'L', 0]]);
    expect(pA.starts).toBe(2);
  });
  it('leaderboards rank by totals, per-game and percentages; no-attempt players sort last', () => {
    expect(rankBy(season.players, 'pts', 'total').map((p) => p.playerId)).toEqual([A, B]);
    const by3 = rankBy(season.players, 'fg3Pct', 'total');
    expect(by3[0]!.playerId).toBe(B); // 1/1
    expect(metricAttempts(by3[0]!, 'fg3Pct')).toBe(1);
    expect(rankBy(season.players, 'ftPct', 'total').map((p) => p.playerId)).toEqual([B, A]); // A has no FTA
  });
  it('an empty season has no percentages or averages', () => {
    const e = seasonStats([]);
    expect([e.winPct, e.ppg, e.team.fgPct]).toEqual([null, null, null]);
  });
});

describe('CSV', () => {
  it('escapes quotes, commas, newlines', () => {
    expect(toCsv([['a,b', 'say "hi"', 'x\ny', 3, null]])).toBe('"a,b","say ""hi""","x\ny",3,\r\n');
  });
  it('neutralises spreadsheet formulas in text but keeps numbers', () => {
    expect(toCsv([['=HYPERLINK("x")', '+1', '-2', '@SUM', -5]])).toBe(`"'=HYPERLINK(""x"")",'+1,'-2,'@SUM,-5\r\n`);
  });
  it('exports season, box score, game log and notes', () => {
    const season = seasonStats([g1, g2].map(gameStats));
    const names = (id: string) => ({ [A]: { firstName: 'Maya', lastName: 'Lopez', jerseyNumber: '1' }, [B]: { firstName: 'Ava', lastName: 'Kim', jerseyNumber: '2' } })[id];
    const csv = seasonStatsCsv(season, names);
    const lines = csv.trim().split('\r\n');
    expect(lines[0]!.startsWith('#,Player,GP,GS,MIN,MPG,PTS')).toBe(true);
    expect(lines.find((l) => l.includes('Maya Lopez'))).toMatch(/^1,Maya Lopez,2,2,/);
    expect(lines.at(-1)).toMatch(/^,Team totals,2,/);
    expect(boxScoreCsv(season.games[0]!, names)).toContain('Final score,,,,6,Opponent 2');
    expect(gameLogCsv(season.players.find((p) => p.playerId === A)!).split('\r\n')[1]).toMatch(/^2026-11-01,vs Opp 1,W,6-2,Y,/);
    expect(notesCsv([{ noteDate: '2026-11-01', category: 'Offense', body: 'Push, then "attack"' }])).toContain('"Push, then ""attack"""');
  });
});
