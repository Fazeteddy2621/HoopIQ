import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeApp, type App } from './helpers.ts';

/** WEB_DIST: the API serves the built web app on the same origin (the Docker prototype). */
let app: App;
beforeAll(async () => {
  const dist = mkdtempSync(path.join(os.tmpdir(), 'hoopiq-dist-'));
  mkdirSync(path.join(dist, 'assets'));
  writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>HoopIQ</title><div id="root"></div>');
  writeFileSync(path.join(dist, 'assets', 'index-abc123.js'), 'console.log(1)');
  writeFileSync(path.join(dist, 'sw.js'), 'self.x=1');
  app = await makeApp({ webDist: dist });
});
afterAll(() => app.close());

describe('serving the web app', () => {
  it('serves the app shell at / and for client routes, uncached', async () => {
    for (const url of ['/', '/games/123', '/s/abc', '/hoopiq/folders/x']) {
      const r = await app.inject({ method: 'GET', url });
      expect(r.statusCode, url).toBe(200);
      expect(r.headers['content-type']).toContain('text/html');
      expect(r.headers['cache-control']).toBe('no-cache');
      expect(r.body).toContain('<div id="root">');
    }
  });
  it('caches hashed assets for a year, but not the service worker', async () => {
    const a = await app.inject({ method: 'GET', url: '/assets/index-abc123.js' });
    expect(a.statusCode).toBe(200);
    expect(a.headers['cache-control']).toContain('immutable');
    const sw = await app.inject({ method: 'GET', url: '/sw.js' });
    expect(sw.headers['cache-control']).toBe('no-cache');
  });
  it('keeps the API JSON: unknown API paths are 404 JSON, the API itself works', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/nope' });
    expect(r.statusCode).toBe(404);
    expect(r.json()).toMatchObject({ error: 'not_found' });
    expect((await app.inject({ method: 'GET', url: '/api/health' })).json()).toEqual({ ok: true });
    expect((await app.inject({ method: 'POST', url: '/somewhere' })).statusCode).toBe(404);
  });
  it('refuses to start with a WEB_DIST that has no build', async () => {
    await expect(makeApp({ webDist: mkdtempSync(path.join(os.tmpdir(), 'hoopiq-empty-')) })).rejects.toThrow(/index.html does not exist/);
  });
});
