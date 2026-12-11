import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { makeApp, makeClient, makeTeam, type App } from './helpers.ts';

let app: App;
let c: Awaited<ReturnType<typeof makeClient>>;
let teamId: string;
beforeAll(async () => {
  app = await makeApp();
  c = await makeClient(app);
  teamId = (await makeTeam(c)).id;
});
afterAll(async () => { await app.close(); await app.closeDb(); });

const add = (body: object) => c.call('POST', `/teams/${teamId}/players`, body);

describe('teams & seasons', () => {
  it('creates a team with a current season and default settings', async () => {
    const r = await c.call('GET', `/teams/${teamId}`);
    expect(r.body.team.role).toBe('owner');
    expect(r.body.seasons).toHaveLength(1);
    expect(r.body.team.currentSeasonId).toBe(r.body.seasons[0].id);
    expect(r.body.team.settings).toEqual({ periods: 4, periodMinutes: 8, overtimeMinutes: 4, foulLimit: 5 });
  });
  it('edits team settings and adds seasons', async () => {
    const r = await c.call('PATCH', `/teams/${teamId}`, { settings: { periods: 2, periodMinutes: 20, overtimeMinutes: 5, foulLimit: 5 } });
    expect(r.body.team.settings.periods).toBe(2);
    const s = await c.call('POST', `/teams/${teamId}/seasons`, { name: 'Summer 2027' });
    expect(s.status).toBe(201);
    expect((await c.call('POST', `/teams/${teamId}/seasons`, { name: 'Summer 2027' })).status).toBe(409);
    expect((await c.call('GET', `/teams/${teamId}`)).body.team.currentSeasonId).toBe(s.body.season.id);
  });
});

describe('players', () => {
  it('adds a player with a unique internal id', async () => {
    const r = await add({ firstName: 'Maya', lastName: 'Lopez', jerseyNumber: '23', position: 'PG', heightCm: 165 });
    expect(r.status).toBe(201);
    expect(r.body.player.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(r.body.player.active).toBe(true);
  });
  it('validates input', async () => {
    expect((await add({ firstName: '', lastName: 'X', jerseyNumber: '5' })).status).toBe(400);
    expect((await add({ firstName: 'A', lastName: 'X', jerseyNumber: '123' })).status).toBe(400);
    expect((await add({ firstName: 'A', lastName: 'X', jerseyNumber: '5', position: 'QB' })).status).toBe(400);
  });
  it('prevents duplicate jersey numbers on the active roster', async () => {
    await add({ firstName: 'Ava', lastName: 'Kim', jerseyNumber: '10' });
    const dup = await add({ firstName: 'Zoe', lastName: 'Ng', jerseyNumber: '10' });
    expect(dup.status).toBe(409);
    expect(dup.body.message).toContain('Ava Kim');
  });
  it('edits a player, including changing jersey number without changing identity', async () => {
    const p = (await add({ firstName: 'Leo', lastName: 'Park', jerseyNumber: '4' })).body.player;
    const r = await c.call('PATCH', `/players/${p.id}`, { jerseyNumber: '44', notes: 'Strong left hand' });
    expect(r.body.player.id).toBe(p.id);
    expect(r.body.player.jerseyNumber).toBe('44');
    expect((await c.call('PATCH', `/players/${p.id}`, { jerseyNumber: '10' })).status).toBe(409);
  });
  it('archives and restores, freeing and reclaiming the jersey', async () => {
    const p = (await add({ firstName: 'Sam', lastName: 'Ortiz', jerseyNumber: '7' })).body.player;
    const a = await c.call('POST', `/players/${p.id}/archive`);
    expect(a.body.player.archivedAt).not.toBeNull();
    const list = (await c.call('GET', `/teams/${teamId}/players`)).body.players;
    expect(list.find((x: { id: string }) => x.id === p.id)).toBeUndefined();
    const archived = (await c.call('GET', `/teams/${teamId}/players?archived=only`)).body.players;
    expect(archived.map((x: { id: string }) => x.id)).toContain(p.id);

    // Someone else takes #7 while Sam is archived → restore must refuse rather than create a duplicate.
    const q = (await add({ firstName: 'Tia', lastName: 'Ward', jerseyNumber: '7' })).body.player;
    expect((await c.call('POST', `/players/${p.id}/restore`)).status).toBe(409);
    await c.call('PATCH', `/players/${q.id}`, { jerseyNumber: '17' });
    const r = await c.call('POST', `/players/${p.id}/restore`);
    expect(r.status).toBe(200);
    expect(r.body.player.archivedAt).toBeNull();
    expect(r.body.player.active).toBe(true);
  });
  it('deletes a player with no game history', async () => {
    const p = (await add({ firstName: 'Del', lastName: 'Me', jerseyNumber: '99' })).body.player;
    expect((await c.call('DELETE', `/players/${p.id}`)).status).toBe(200);
    expect((await c.call('GET', `/players/${p.id}`)).status).toBe(404);
  });
  it('lists players ordered by jersey with 00 first', async () => {
    await add({ firstName: 'Dbl', lastName: 'Zero', jerseyNumber: '00' });
    const nums = (await c.call('GET', `/teams/${teamId}/players`)).body.players.map((p: { jerseyNumber: string }) => p.jerseyNumber);
    expect(nums[0]).toBe('00');
    const ints = nums.slice(1).map(Number);
    expect(ints).toEqual([...ints].sort((a, b) => a - b));
  });
});
