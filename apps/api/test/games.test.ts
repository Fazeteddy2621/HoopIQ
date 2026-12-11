import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { computeBoxScore, reconcile, points, gameEventSchema, type GameEvent, type GameEventType, type SyncOpInput } from '@hoopiq/shared';
import { makeApp, makeClient, makeTeam, type App } from './helpers.ts';

let app: App;
let c: Awaited<ReturnType<typeof makeClient>>;
let team: { id: string; currentSeasonId: string };
const P: { id: string; jerseyNumber: string }[] = [];
const settings = { periods: 4, periodMinutes: 8, overtimeMinutes: 4, foulLimit: 5 };
const now = () => new Date().toISOString();

beforeAll(async () => {
  app = await makeApp();
  c = await makeClient(app);
  team = await makeTeam(c);
  for (let i = 1; i <= 7; i++) {
    const r = await c.call('POST', `/teams/${team.id}/players`, { firstName: `P${i}`, lastName: 'Test', jerseyNumber: String(i) });
    P.push(r.body.player);
  }
});
afterAll(async () => { await app.close(); });

const sync = (client: typeof c, ops: SyncOpInput[]) => client.call('POST', '/sync', { ops });
const op = <const T extends object>(o: T) => ({ opId: randomUUID(), createdAt: now(), ...o });

async function newGame(client = c, roster = P.slice(0, 6).map((p, i) => ({ playerId: p.id, starter: i < 5, jerseyNumber: p.jerseyNumber }))) {
  const id = randomUUID();
  const r = await sync(client, [op({ kind: 'game.create', game: {
    id, teamId: team.id, seasonId: team.currentSeasonId, opponent: 'Hawks', scheduledAt: now(), location: 'Home gym', settings, roster,
  } })]);
  return { id, r };
}
function ev(gameId: string, type: GameEventType, playerId: string | null, extra: Partial<GameEvent> = {}): GameEvent {
  return gameEventSchema.parse({ id: randomUUID(), gameId, type, playerId, period: 1, clockMs: 400000, recordedAt: now(), ...extra });
}
const rec = (e: GameEvent, extra: { confirmFinal?: boolean } = {}): SyncOpInput => ({ opId: randomUUID(), createdAt: now(), kind: 'event.record', event: e, ...extra });
async function serverBox(gameId: string) {
  const g = await c.call('GET', `/games/${gameId}`);
  return { box: computeBoxScore(g.body.events.map((e: GameEvent) => gameEventSchema.parse(e))), game: g.body };
}

describe('games via sync', () => {
  it('creates a game with roster and starters, idempotently', async () => {
    const { id, r } = await newGame();
    expect(r.body.results[0].status).toBe('applied');
    const g = (await c.call('GET', `/games/${id}`)).body;
    expect(g.game.status).toBe('scheduled');
    expect(g.roster).toHaveLength(6);
    expect(g.roster.filter((x: { starter: boolean }) => x.starter)).toHaveLength(5);
    expect(g.game.settings).toEqual(settings);
    const list = (await c.call('GET', `/teams/${team.id}/games`)).body.games;
    expect(list.find((x: { id: string }) => x.id === id)).toMatchObject({ opponent: 'Hawks', ourScore: 0, oppScore: 0 });
  });

  it('rejects more than 5 starters and players from other teams', async () => {
    const six = P.slice(0, 6).map((p) => ({ playerId: p.id, starter: true, jerseyNumber: p.jerseyNumber }));
    expect((await newGame(c, six)).r.body.results[0]).toMatchObject({ status: 'rejected', code: 'invalid' });
    const bad = [{ playerId: randomUUID(), starter: false, jerseyNumber: '9' }];
    expect((await newGame(c, bad)).r.body.results[0]).toMatchObject({ status: 'rejected', code: 'invalid' });
  });

  it('records every statistical action and the score matches the stats engine', async () => {
    const { id } = await newGame();
    const a = P[0]!.id, b = P[1]!.id;
    const events = [
      ev(id, 'FG2_MADE', a), ev(id, 'FG2_MISS', a), ev(id, 'FG3_MADE', b), ev(id, 'FG3_MISS', b), ev(id, 'FT_MADE', a), ev(id, 'FT_MISS', a),
      ev(id, 'OREB', a), ev(id, 'DREB', b), ev(id, 'AST', b), ev(id, 'STL', a), ev(id, 'BLK', b),
      ev(id, 'TOV', a, { turnoverType: 'bad_pass' }), ev(id, 'TOV', null, { turnoverType: 'shot_clock' }), ev(id, 'PF', b),
      ev(id, 'OPP_SCORE', null, { value: 3 }), ev(id, 'OPP_SCORE', null, { value: 2 }),
    ];
    const r = await sync(c, events.map((e) => rec(e)));
    expect(r.body.results.every((x: { status: string }) => x.status === 'applied')).toBe(true);
    const { box } = await serverBox(id);
    expect(points(box.players.get(a)!)).toBe(3);
    expect(points(box.players.get(b)!)).toBe(3);
    expect(box.ourScore).toBe(6);
    expect(box.oppScore).toBe(5);
    expect(box.team.tov).toBe(2);
    expect(box.unattributed.tov).toBe(1);
    expect(box.players.get(a)!.tov).toBe(1);
    expect(reconcile(box)).toEqual([]);
    const list = (await c.call('GET', `/teams/${team.id}/games`)).body.games;
    expect(list.find((x: { id: string }) => x.id === id)).toMatchObject({ ourScore: 6, oppScore: 5 });
  });

  it('never counts a retried op or a re-sent event twice', async () => {
    const { id } = await newGame();
    const e = ev(id, 'FG3_MADE', P[0]!.id);
    const o = rec(e);
    expect((await sync(c, [o])).body.results[0].status).toBe('applied');
    expect((await sync(c, [o])).body.results[0].status).toBe('duplicate'); // same op retried
    expect((await sync(c, [rec(e)])).body.results[0].status).toBe('applied'); // same event, new op id
    const { box } = await serverBox(id);
    expect(box.ourScore).toBe(3);
    expect((await serverBox(id)).game.events).toHaveLength(1);
  });

  it('undo voids an event (idempotently) and corrections preserve history', async () => {
    const { id } = await newGame();
    const e1 = ev(id, 'FG2_MADE', P[0]!.id);
    const e2 = ev(id, 'TOV', P[0]!.id);
    await sync(c, [rec(e1), rec(e2)]);
    // undo the turnover
    const undo = op({ kind: 'event.void', gameId: id, eventId: e2.id, reason: 'undo' });
    expect((await sync(c, [undo])).body.results[0].status).toBe('applied');
    expect((await sync(c, [op({ kind: 'event.void', gameId: id, eventId: e2.id, reason: 'undo again' })])).body.results[0].status).toBe('applied');
    // correct the basket: it was player 2
    const fix = ev(id, 'FG2_MADE', P[1]!.id, { correctsEventId: e1.id, source: 'manual' });
    await sync(c, [op({ kind: 'event.void', gameId: id, eventId: e1.id, reason: 'wrong player' }), rec(fix)]);
    const { box, game } = await serverBox(id);
    expect(box.players.get(P[0]!.id)).toBeUndefined();
    expect(points(box.players.get(P[1]!.id)!)).toBe(2);
    expect(box.team.tov).toBe(0);
    expect(game.events).toHaveLength(3); // nothing deleted
    const voided = game.events.find((x: GameEvent) => x.id === e2.id);
    expect(voided.voidReason).toBe('undo'); // first void wins, second was a no-op
    const audit = (await c.call('GET', `/games/${id}/audit`)).body.audit;
    expect(audit.filter((a: { action: string }) => a.action === 'void')).toHaveLength(2);
    expect(audit.filter((a: { action: string }) => a.action === 'record')).toHaveLength(3);
  });

  it('rejects events for players not in the game roster until they are added', async () => {
    const { id } = await newGame();
    const extra = P[6]!;
    const e = ev(id, 'DREB', extra.id);
    expect((await sync(c, [rec(e)])).body.results[0]).toMatchObject({ status: 'rejected', code: 'invalid' });
    const r = await sync(c, [op({ kind: 'game.roster', gameId: id, playerId: extra.id, jerseyNumber: extra.jerseyNumber }), rec({ ...e, id: randomUUID() })]);
    expect(r.body.results.map((x: { status: string }) => x.status)).toEqual(['applied', 'applied']);
  });

  it('protects final games: stats change only with explicit confirmation', async () => {
    const { id } = await newGame();
    const clock = { period: 4, clockMs: 0, running: false, anchorAt: Date.now() };
    await sync(c, [op({ kind: 'game.state', gameId: id, clock: { ...clock, period: 1, clockMs: 480000 }, status: 'live' }), rec(ev(id, 'FG2_MADE', P[0]!.id))]);
    expect((await c.call('GET', `/games/${id}`)).body.game.status).toBe('live');
    await sync(c, [op({ kind: 'game.state', gameId: id, clock, status: 'final' })]);
    const g = (await c.call('GET', `/games/${id}`)).body.game;
    expect(g.status).toBe('final');
    expect(g.finalizedAt).not.toBeNull();

    const late = ev(id, 'FG3_MADE', P[0]!.id);
    expect((await sync(c, [rec(late)])).body.results[0]).toMatchObject({ status: 'rejected', code: 'game_final' });
    expect((await sync(c, [op({ kind: 'game.state', gameId: id, clock, status: 'live' })])).body.results[0].code).toBe('game_final');
    expect((await sync(c, [op({ kind: 'game.minutes', gameId: id, playerId: P[0]!.id, minutesOverrideMs: 60000 })])).body.results[0].code).toBe('game_final');
    expect((await serverBox(id)).box.ourScore).toBe(2);

    expect((await sync(c, [rec({ ...late, id: randomUUID() }, { confirmFinal: true })])).body.results[0].status).toBe('applied');
    expect((await serverBox(id)).box.ourScore).toBe(5);
    const audit = (await c.call('GET', `/games/${id}/audit`)).body.audit;
    expect(audit.some((a: { detail: { afterFinal?: boolean } | null }) => a.detail?.afterFinal === true)).toBe(true);

    expect((await c.call('POST', `/games/${id}/reopen`, {})).status).toBe(400);
    expect((await c.call('POST', `/games/${id}/reopen`, { confirm: true })).body.game.status).toBe('live');
  });

  it('detects conflicting metadata edits instead of silently overwriting', async () => {
    const { id } = await newGame();
    const first = await sync(c, [op({ kind: 'game.meta', gameId: id, baseVersion: 1, patch: { location: 'Gym A' } })]);
    expect(first.body.results[0].status).toBe('applied');
    const stale = await sync(c, [op({ kind: 'game.meta', gameId: id, baseVersion: 1, patch: { location: 'Gym B' } })]);
    expect(stale.body.results[0]).toMatchObject({ status: 'rejected', code: 'conflict' });
    const g = (await c.call('GET', `/games/${id}`)).body.game;
    expect(g.location).toBe('Gym A');
    expect(g.version).toBe(2);
  });

  it('applies the most recent clock state when ops arrive out of order', async () => {
    const { id } = await newGame();
    const t = Date.now();
    const newer = { opId: randomUUID(), createdAt: new Date(t + 5000).toISOString(), kind: 'game.state' as const, gameId: id, clock: { period: 2, clockMs: 100000, running: false, anchorAt: t + 5000 } };
    const older = { opId: randomUUID(), createdAt: new Date(t).toISOString(), kind: 'game.state' as const, gameId: id, clock: { period: 1, clockMs: 300000, running: true, anchorAt: t } };
    await sync(c, [newer, older]);
    expect((await c.call('GET', `/games/${id}`)).body.game.clock).toMatchObject({ period: 2, clockMs: 100000 });
  });

  it('manual minutes corrections are stored and audited', async () => {
    const { id } = await newGame();
    await sync(c, [op({ kind: 'game.minutes', gameId: id, playerId: P[0]!.id, minutesOverrideMs: 754000 })]);
    const g = (await c.call('GET', `/games/${id}`)).body;
    expect(g.roster.find((r: { playerId: string }) => r.playerId === P[0]!.id).minutesOverrideMs).toBe(754000);
  });

  it('an AI detection can be confirmed into the box score only once', async () => {
    const { id } = await newGame();
    const aiEventId = randomUUID();
    const a = ev(id, 'STL', P[0]!.id, { source: 'ai_confirmed', aiEventId });
    const b = ev(id, 'STL', P[0]!.id, { source: 'ai_confirmed', aiEventId });
    const r = await sync(c, [rec(a), rec(b)]);
    expect(r.body.results.map((x: { status: string }) => x.status)).toEqual(['applied', 'rejected']);
    expect((await serverBox(id)).box.team.stl).toBe(1);
  });

  it('attaches quick notes to a game', async () => {
    const { id } = await newGame();
    const note = { id: randomUUID(), teamId: team.id, gameId: id, playerId: P[0]!.id, category: 'defense' as const, body: 'Great help-side rotation', noteDate: now().slice(0, 10), period: 2, clockMs: 120000 };
    expect((await sync(c, [op({ kind: 'note.create', note }), op({ kind: 'note.create', note })])).body.results.map((x: { status: string }) => x.status)).toEqual(['applied', 'applied']);
    const g = (await c.call('GET', `/games/${id}`)).body;
    expect(g.notes).toHaveLength(1);
    expect(g.notes[0]).toMatchObject({ category: 'defense', period: 2 });
  });

  it("other users can't read or write this team's games", async () => {
    const { id } = await newGame();
    const other = await makeClient(app);
    expect((await other.call('GET', `/games/${id}`)).status).toBe(404);
    expect((await other.call('GET', `/teams/${team.id}/games`)).status).toBe(404);
    const r = await sync(other, [rec(ev(id, 'FG3_MADE', P[0]!.id)), op({ kind: 'event.void', gameId: id, eventId: randomUUID(), reason: 'x' })]);
    expect(r.body.results.map((x: { code: string }) => x.code)).toEqual(['forbidden', 'forbidden']);
    expect((await other.call('DELETE', `/games/${id}`, { confirm: true })).status).toBe(404);
  });

  it('blocks deleting a player who has game history', async () => {
    const r = await c.call('DELETE', `/players/${P[0]!.id}`);
    expect(r.status).toBe(409);
    expect(r.body.message).toContain('Archive');
  });

  it('deletes a game only with confirmation', async () => {
    const { id } = await newGame();
    expect((await c.call('DELETE', `/games/${id}`, {})).status).toBe(400);
    expect((await c.call('DELETE', `/games/${id}`, { confirm: true })).status).toBe(200);
    expect((await c.call('GET', `/games/${id}`)).status).toBe(404);
  });
});
