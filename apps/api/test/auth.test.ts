import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { makeApp, makeClient, makeTeam, type App } from './helpers.ts';

let app: App;
beforeAll(async () => { app = await makeApp(); });
afterAll(async () => { await app.close(); await app.closeDb(); });

describe('auth', () => {
  it('registers, reads the session, logs out', async () => {
    const c = await makeClient(app);
    expect((await c.call('GET', '/auth/me')).body.user.email).toBe(c.email);
    await c.call('POST', '/auth/logout');
    expect((await c.call('GET', '/auth/me')).status).toBe(401);
  });

  it('rejects duplicate emails, weak passwords and bad credentials', async () => {
    const c = await makeClient(app);
    const dup = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: c.email.toUpperCase(), password: 'another long password', displayName: 'X' } });
    expect(dup.statusCode).toBe(409);
    const weak = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'w@example.test', password: 'short', displayName: 'X' } });
    expect(weak.statusCode).toBe(400);
    const bad = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: c.email, password: 'wrong password!' } });
    expect(bad.statusCode).toBe(401);
    const good = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: c.email, password: 'correct horse battery' } });
    expect(good.statusCode).toBe(200);
    expect(good.cookies.find((k) => k.name === 'hoopiq_session')?.httpOnly).toBe(true);
  });

  it('requires a session for data routes', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/teams' });
    expect(r.statusCode).toBe(401);
  });

  it("prevents a user from reading or editing another user's team", async () => {
    const owner = await makeClient(app);
    const other = await makeClient(app);
    const team = await makeTeam(owner);
    expect((await other.call('GET', `/teams/${team.id}`)).status).toBe(404);
    expect((await other.call('GET', `/teams/${team.id}/players`)).status).toBe(404);
    expect((await other.call('POST', `/teams/${team.id}/players`, { firstName: 'A', lastName: 'B', jerseyNumber: '1' })).status).toBe(404);
    expect((await other.call('GET', '/teams')).body.teams).toEqual([]);
    const p = await owner.call('POST', `/teams/${team.id}/players`, { firstName: 'A', lastName: 'B', jerseyNumber: '1' });
    expect((await other.call('GET', `/players/${p.body.player.id}`)).status).toBe(404);
    expect((await other.call('PATCH', `/players/${p.body.player.id}`, { firstName: 'Hacked' })).status).toBe(404);
  });
});
