import { describe, it, expect } from 'vitest';
import {
  computeBoxScore, reconcile, points, fgPct, fg3Pct, ftPct, pct, formatPct,
  seasonLine, emptyLine, gameEventSchema, type GameEvent, type GameEventType, type TurnoverType,
  STAT_EVENT_TYPES,
} from '../src/index.ts';

const GAME = '00000000-0000-4000-8000-000000000001';
const A = '00000000-0000-4000-8000-0000000000a1';
const B = '00000000-0000-4000-8000-0000000000b1';
let n = 0;
function ev(type: GameEventType, playerId: string | null, extra: Partial<GameEvent> = {}): GameEvent {
  n++;
  return gameEventSchema.parse({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    gameId: GAME, type, playerId, period: 1, clockMs: 480000,
    recordedAt: new Date(1700000000000 + n).toISOString(),
    ...extra,
  });
}

describe('points', () => {
  it('is (2PM×2) + (3PM×3) + FTM', () => {
    expect(points({ fg2m: 4, fg3m: 3, ftm: 5 })).toBe(8 + 9 + 5);
    expect(points({ fg2m: 0, fg3m: 0, ftm: 0 })).toBe(0);
  });
  it('derives from events', () => {
    const box = computeBoxScore([
      ev('FG2_MADE', A), ev('FG2_MISS', A), ev('FG3_MADE', A), ev('FT_MADE', A), ev('FT_MISS', A),
    ]);
    const a = box.players.get(A)!;
    expect(points(a)).toBe(6);
    expect([a.fg2m, a.fg2a, a.fg3m, a.fg3a, a.ftm, a.fta]).toEqual([1, 2, 1, 1, 1, 2]);
    expect(box.ourScore).toBe(6);
  });
});

describe('every statistical action', () => {
  const expected: Record<(typeof STAT_EVENT_TYPES)[number], Partial<Record<string, number>>> = {
    FG2_MADE: { fg2m: 1, fg2a: 1 }, FG2_MISS: { fg2a: 1 },
    FG3_MADE: { fg3m: 1, fg3a: 1 }, FG3_MISS: { fg3a: 1 },
    FT_MADE: { ftm: 1, fta: 1 }, FT_MISS: { fta: 1 },
    OREB: { oreb: 1 }, DREB: { dreb: 1 }, AST: { ast: 1 }, STL: { stl: 1 },
    BLK: { blk: 1 }, TOV: { tov: 1 }, PF: { pf: 1 },
  };
  for (const [type, fields] of Object.entries(expected)) {
    it(`${type} increments exactly ${JSON.stringify(fields)}`, () => {
      const line = computeBoxScore([ev(type as GameEventType, A)]).players.get(A)!;
      const base = emptyLine();
      for (const k of Object.keys(base) as (keyof typeof base)[]) {
        if (k === 'tovByType') continue;
        expect(line[k], k).toBe(fields[k] ?? 0);
      }
    });
  }
});

describe('shooting percentages', () => {
  it('handles zero attempts as null, not 0 or NaN', () => {
    expect(pct(0, 0)).toBeNull();
    expect(fgPct(emptyLine())).toBeNull();
    expect(formatPct(null)).toBe('—');
  });
  it('FG% uses total FGM / total FGA across 2s and 3s', () => {
    const line = computeBoxScore([
      ev('FG2_MADE', A), ev('FG2_MISS', A), ev('FG3_MADE', A), ev('FG3_MISS', A), ev('FG3_MISS', A),
      ev('FT_MADE', A), ev('FT_MADE', A), ev('FT_MISS', A),
    ]).players.get(A)!;
    expect(fgPct(line)).toBeCloseTo(2 / 5);
    expect(fg3Pct(line)).toBeCloseTo(1 / 3);
    expect(ftPct(line)).toBeCloseTo(2 / 3);
  });
  it('season percentages come from aggregate makes/attempts, not averaged game %', () => {
    const g1 = computeBoxScore([ev('FG2_MADE', A)]).players.get(A)!; // 1/1 = 100%
    const g2 = computeBoxScore([ev('FG2_MADE', A), ...Array.from({ length: 9 }, () => ev('FG2_MISS', A))]).players.get(A)!; // 1/10
    const s = seasonLine([{ line: g1, minutesMs: 0 }, { line: g2, minutesMs: 0 }]);
    expect(s.fgPct).toBeCloseTo(2 / 11); // NOT (100% + 10%)/2 = 55%
    expect(s.games).toBe(2);
    expect(s.perGame.pts).toBe(2);
  });
});

describe('turnovers and team reconciliation', () => {
  it('a player turnover counts once for the player and once for the team', () => {
    const box = computeBoxScore([ev('TOV', A, { turnoverType: 'bad_pass' })]);
    expect(box.players.get(A)!.tov).toBe(1);
    expect(box.team.tov).toBe(1);
    expect(box.unattributed.tov).toBe(0);
    expect(box.team.tovByType.bad_pass).toBe(1);
  });
  it('unattributed team turnovers stay separately identified', () => {
    const box = computeBoxScore([ev('TOV', A), ev('TOV', null, { turnoverType: 'shot_clock' })]);
    expect(box.team.tov).toBe(2);
    expect(box.unattributed.tov).toBe(1);
    expect(box.unattributed.tovByType.shot_clock).toBe(1);
  });
  it('untyped turnovers are bucketed as unknown', () => {
    const box = computeBoxScore([ev('TOV', A)]);
    expect(box.team.tovByType.unknown).toBe(1);
  });
  it('team totals reconcile with players + unattributed', () => {
    const types: GameEventType[] = ['FG2_MADE', 'FG3_MISS', 'OREB', 'DREB', 'AST', 'STL', 'BLK', 'TOV', 'PF', 'FT_MADE'];
    const events = types.flatMap((t) => [ev(t, A), ev(t, B), ev(t, null)]);
    const box = computeBoxScore(events);
    expect(reconcile(box)).toEqual([]);
    expect(box.team.tov).toBe(3);
    expect(points(box.team)).toBe((2 + 1) * 3);
  });
});

describe('undo, corrections and duplicates', () => {
  it('voided events never count', () => {
    const e = ev('FG3_MADE', A, { voidedAt: new Date().toISOString(), voidReason: 'undo' });
    const box = computeBoxScore([e]);
    expect(box.players.get(A)).toBeUndefined();
    expect(box.ourScore).toBe(0);
  });
  it('a correction (void + replacement) moves the stat to the right player without double counting', () => {
    const orig = ev('FG2_MADE', A);
    const voided = { ...orig, voidedAt: new Date().toISOString(), voidReason: 'wrong player' };
    const fixed = ev('FG2_MADE', B, { correctsEventId: orig.id, source: 'manual' });
    const box = computeBoxScore([voided, fixed]);
    expect(box.players.get(A)).toBeUndefined();
    expect(points(box.players.get(B)!)).toBe(2);
    expect(box.ourScore).toBe(2);
  });
  it('the same event replayed twice (sync retry) counts once', () => {
    const e = ev('TOV', A);
    const box = computeBoxScore([e, { ...e }]);
    expect(box.players.get(A)!.tov).toBe(1);
    expect(box.team.tov).toBe(1);
  });
});

describe('score', () => {
  it('tracks opponent score and manual corrections separately from player stats', () => {
    const box = computeBoxScore([
      ev('FG2_MADE', A),
      ev('OPP_SCORE', null, { value: 3 }),
      ev('OPP_SCORE', null, { value: 2, period: 2 }),
      ev('SCORE_ADJUST', null, { team: 'us', value: 1 }),
      ev('SCORE_ADJUST', null, { team: 'opp', value: -2, period: 2 }),
    ]);
    expect(box.ourScore).toBe(3);
    expect(points(box.team)).toBe(2); // adjustment not attributed to anyone
    expect(box.oppScore).toBe(3);
    expect(box.oppByPeriod.get(2)).toBe(0);
  });
  it('rejects invalid events', () => {
    expect(() => gameEventSchema.parse({ id: 'x', gameId: GAME, type: 'FG2_MADE', playerId: null, period: 1, clockMs: 0, recordedAt: 'now' })).toThrow();
    expect(() => ev('TOV', A, { turnoverType: 'nope' as TurnoverType })).toThrow();
  });
});
