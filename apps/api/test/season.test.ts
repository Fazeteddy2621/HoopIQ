import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { gameEventSchema, points, type GameEvent, type GameEventType, type SyncOpInput } from '@hoopiq/shared';
import { makeApp, makeClient, makeTeam, type App } from './helpers.ts';

let app: App;
let c: Awaited<ReturnType<typeof makeClient>>;
let team: { id: string; currentSeasonId: string };
const P: { id: string; jerseyNumber: string }[] = [];
const settings = { periods: 4, periodMinutes: 8, overtimeMinutes: 4, foulLimit: 5 };
let t = Date.parse('2026-11-01T18:00:00Z');
const at = () => new Date((t += 1000)).toISOString();

const op = <const T extends object>(o: T) => ({ opId: randomUUID(), createdAt: at(), ...o });
const sync = async (ops: SyncOpInput[]) => {
  const r = await c.call('POST', '/sync', { ops });
  for (const x of r.body.results) if (x.status === 'rejected') throw new Error(JSON.stringify(x));
  return r;
};
function ev(gameId: string, type: GameEventType, playerId: string | null, extra: Partial<GameEvent> = {}): GameEvent {
  return gameEventSchema.parse({ id: randomUUID(), gameId, type, playerId, period: 1, clockMs: 400000, recordedAt: at(), ...extra });
}
const rec = (e: GameEvent, confirmFinal = false): SyncOpInput => op({ kind: 'event.record' as const, event: e, confirmFinal });

async function playGame(day: string, opponent: string, events: (id: string) => GameEvent[], status: 'final' | 'live' = 'final', seasonId = team.currentSeasonId) {
  const id = randomUUID();
  await sync([
    op({ kind: 'game.create' as const, game: {
      id, teamId: team.id, seasonId, opponent, scheduledAt: `${day}T18:00:00.000Z`, settings,
      roster: P.slice(0, 3).map((p, i) => ({ playerId: p.id, starter: i < 2, jerseyNumber: p.jerseyNumber })),
    } }),
    ...events(id).map((e) => rec(e)),
    op({ kind: 'game.state' as const, gameId: id, clock: { period: 4, clockMs: 0, running: false, anchorAt: 0 }, status }),
  ]);
  return id;
}

let g1 = '';
beforeAll(async () => {
  app = await makeApp();
  c = await makeClient(app);
  team = await makeTeam(c);
  for (let i = 1; i <= 3; i++) P.push((await c.call('POST', `/teams/${team.id}/players`, { firstName: `P${i}`, lastName: 'Season', jerseyNumber: String(i) })).body.player);
  const [a, b] = [P[0]!.id, P[1]!.id];
  // W 6–2: a 2PT + 3PT (2/2, 1/1 3P), b 1/2 FT + bad pass, team shot-clock TO
  g1 = await playGame('2026-11-01', 'Hawks', (id) => [
    ev(id, 'SUB_IN', a, { clockMs: 480000 }), ev(id, 'SUB_IN', b, { clockMs: 480000 }),
    ev(id, 'FG2_MADE', a), ev(id, 'FG3_MADE', a), ev(id, 'FT_MISS', b), ev(id, 'FT_MADE', b),
    ev(id, 'TOV', b, { turnoverType: 'bad_pass' }), ev(id, 'TOV', null, { turnoverType: 'shot_clock' }),
    ev(id, 'OPP_SCORE', null, { value: 2, period: 2 }),
  ]);
  // L 3–4: a 0/2 3P, b 3PT made
  await playGame('2026-11-08', 'Owls', (id) => [
    ev(id, 'SUB_IN', a, { clockMs: 480000 }), ev(id, 'SUB_IN', b, { clockMs: 480000 }),
    ev(id, 'FG3_MISS', a), ev(id, 'FG3_MISS', a), ev(id, 'FG3_MADE', b), ev(id, 'OPP_SCORE', null, { value: 4 }),
  ]);
  // A live game: listed elsewhere, never counted in season stats
  await playGame('2026-11-15', 'Lions', (id) => [ev(id, 'FG3_MADE', P[2]!.id)], 'live');
});
afterAll(async () => { await app.close(); });

describe('season statistics', () => {
  it('aggregates final games only, with record and team totals', async () => {
    const r = await c.call('GET', `/teams/${team.id}/stats?seasonId=${team.currentSeasonId}`);
    expect(r.status).toBe(200);
    const s = r.body.season;
    expect(s.games.map((g: { opponent: string }) => g.opponent)).toEqual(['Hawks', 'Owls']);
    expect(s.record).toEqual({ w: 1, l: 1, t: 0 });
    expect([s.pointsFor, s.pointsAgainst, s.ppg]).toEqual([9, 6, 4.5]);
    expect(points(s.team.totals)).toBe(9);
    expect(s.team.totals.tov).toBe(2); // b's TO once + team TO once
    expect(s.unattributed.tov).toBe(1);
    expect(s.players.find((p: { playerId: string }) => p.playerId === P[2]!.id)).toBeUndefined(); // only in the live game
    expect(r.body.players).toHaveLength(3);
  });

  it('player season line uses aggregate percentages and has a game log', async () => {
    const r = await c.call('GET', `/players/${P[0]!.id}/stats`);
    const p = r.body.player;
    expect(p.games).toBe(2);
    expect(p.fg3Pct).toBeCloseTo(1 / 3); // 1/3, not the 50% average of 100% and 0%
    expect(p.gameLog.map((e: { opponent: string; result: string }) => `${e.opponent}:${e.result}`)).toEqual(['Hawks:W', 'Owls:L']);
    expect(p.minutesMs).toBe(2 * 32 * 60000);
    expect(r.body.teamGames).toBe(2);
  });

  it('a player who has not played gets an empty line, not an error', async () => {
    const r = await c.call('GET', `/players/${P[2]!.id}/stats`);
    expect(r.body.player).toMatchObject({ games: 0, fgPct: null, gameLog: [] });
  });

  it('season totals update when a final game is corrected (with confirmation)', async () => {
    const before = (await c.call('GET', `/players/${P[1]!.id}/stats`)).body.player;
    await sync([rec(ev(g1, 'FG2_MADE', P[1]!.id), true)]);
    const after = (await c.call('GET', `/players/${P[1]!.id}/stats`)).body.player;
    expect(points(after.totals)).toBe(points(before.totals) + 2);
    const s = (await c.call('GET', `/teams/${team.id}/stats`)).body.season;
    expect(s.pointsFor).toBe(11);
  });

  it('filters by season', async () => {
    const s2 = await c.call('POST', `/teams/${team.id}/seasons`, { name: 'Next season' });
    expect(s2.status).toBe(201);
    const r = await c.call('GET', `/teams/${team.id}/stats?seasonId=${s2.body.season.id}`);
    expect(r.body.season).toMatchObject({ games: [], winPct: null, ppg: null });
  });

  it("other users can't read a team's stats", async () => {
    const other = await makeClient(app);
    expect((await other.call('GET', `/teams/${team.id}/stats`)).status).toBe(404);
    expect((await other.call('GET', `/players/${P[0]!.id}/stats`)).status).toBe(404);
  });
});

describe('notes', () => {
  const ids: string[] = [];
  beforeAll(async () => {
    const mk = (body: string, extra: object = {}) => {
      const id = randomUUID();
      ids.push(id);
      return op({ kind: 'note.create' as const, note: { id, teamId: team.id, body, noteDate: '2026-11-02', category: 'general', ...extra } });
    };
    await sync([
      mk('Great defensive rebounding tonight', { category: 'rebounding', playerId: P[0]!.id, gameId: g1 }),
      mk('Work on weak-hand dribbling', { category: 'ball_handling', playerId: P[1]!.id, noteDate: '2026-11-10' }),
      mk('Team chemistry is improving', { category: 'team_chemistry', noteDate: '2026-10-20' }),
      mk('=cmd|calc formula text', { noteDate: '2026-10-01' }),
    ]);
  });

  const list = async (qs = '') => (await c.call('GET', `/teams/${team.id}/notes${qs}`)).body;

  it('lists newest first with player and game context', async () => {
    const r = await list();
    expect(r.notes.map((n: { body: string }) => n.body)[0]).toBe('Work on weak-hand dribbling');
    const reb = r.notes.find((n: { category: string }) => n.category === 'rebounding');
    expect(reb.player).toMatchObject({ firstName: 'P1' });
    expect(reb.game).toMatchObject({ opponent: 'Hawks' });
  });
  it('searches by word (stemmed) and by partial text', async () => {
    expect((await list('?q=rebounds')).notes).toHaveLength(1); // stem match
    expect((await list('?q=dribb')).notes).toHaveLength(1); // substring
    expect((await list('?q=100%25')).notes).toHaveLength(0); // % is literal, not a wildcard
  });
  it('filters by category, player, game and date range', async () => {
    expect((await list('?category=ball_handling')).notes).toHaveLength(1);
    expect((await list(`?playerId=${P[0]!.id}`)).notes).toHaveLength(1);
    expect((await list(`?gameId=${g1}`)).notes).toHaveLength(1);
    expect((await list('?from=2026-10-15&to=2026-11-05')).notes.map((n: { body: string }) => n.body).sort())
      .toEqual(['Great defensive rebounding tonight', 'Team chemistry is improving']);
  });
  it('paginates', async () => {
    const r = await list('?limit=2');
    expect(r.notes).toHaveLength(2);
    expect(r.more).toBe(true);
    expect((await list('?limit=2&offset=2')).more).toBe(false);
  });
  it('edits with a version check, never silently overwriting', async () => {
    const id = ids[2]!;
    const ok = await c.call('PATCH', `/notes/${id}`, { version: 1, body: 'Chemistry is much better', category: 'team_chemistry' });
    expect(ok.status).toBe(200);
    expect(ok.body.note).toMatchObject({ version: 2, body: 'Chemistry is much better' });
    const stale = await c.call('PATCH', `/notes/${id}`, { version: 1, body: 'stale edit' });
    expect(stale.status).toBe(409);
    expect((await c.call('PATCH', `/notes/${id}`, { version: 2, playerId: randomUUID() })).status).toBe(400);
  });
  it('deletes only with confirmation', async () => {
    const id = ids[3]!;
    expect((await c.call('DELETE', `/notes/${id}`, {})).status).toBe(400);
    expect((await c.call('DELETE', `/notes/${id}`, { confirm: true })).status).toBe(200);
    expect((await list()).notes.find((n: { id: string }) => n.id === id)).toBeUndefined();
  });
  it("other users can't read, edit or delete a team's notes", async () => {
    const other = await makeClient(app);
    expect((await other.call('GET', `/teams/${team.id}/notes`)).status).toBe(404);
    expect((await other.call('PATCH', `/notes/${ids[0]}`, { version: 1, body: 'x' })).status).toBe(404);
    expect((await other.call('DELETE', `/notes/${ids[0]}`, { confirm: true })).status).toBe(404);
  });
});
