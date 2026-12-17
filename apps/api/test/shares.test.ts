import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeApp, makeClient, makeTeam, type App } from './helpers.ts';
import { uploadFile, waitForStatus, ffmpeg } from './video-helpers.ts';

const PART = 256 * 1024;
const fixtures = mkdtempSync(path.join(os.tmpdir(), 'hoopiq-share-f-'));
let app: App;
let c: Awaited<ReturnType<typeof makeClient>>;
let team: { id: string };
let videoId: string;
const clipIds: string[] = [];

const pub = (url: string, headers: Record<string, string> = {}) => app.inject({ method: 'GET', url: `/api/public${url}`, headers });

async function waitShare(id: string, status: 'ready' | 'failed') {
  const until = Date.now() + 90_000;
  for (;;) {
    const s = (await c.call('GET', `/shares/${id}`)).body.share;
    if (s.status === status) return s;
    if (s.status === 'failed') throw new Error(`share failed: ${s.error}`);
    if (Date.now() > until) throw new Error(`share stuck in ${s.status}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

beforeAll(async () => {
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=15:duration=20', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=20',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '15', '-c:a', 'aac', '-shortest', path.join(fixtures, 'game.mp4')]);
  app = await makeApp({ videoDir: mkdtempSync(path.join(os.tmpdir(), 'hoopiq-share-v-')), uploadPartBytes: PART, queuePrefix: `hoopiq-test-${randomUUID()}`, videoWorker: 'embedded' });
  c = await makeClient(app);
  team = await makeTeam(c);
  videoId = (await uploadFile(app, c, team.id, path.join(fixtures, 'game.mp4'), PART)).id;
  await waitForStatus(c, videoId, 'ready');
  for (const [s, e, t] of [[1000, 4000, 'Steal'], [6000, 9000, 'Layup'], [12000, 15000, 'Block']] as const) {
    const r = await c.call('POST', `/videos/${videoId}/clips`, { startMs: s, endMs: e, title: t });
    expect(r.status).toBe(201);
    clipIds.push(r.body.clip.id);
  }
}, 120_000);
afterAll(async () => {
  await app.videoDeps.queue.queue.obliterate({ force: true }).catch(() => {});
  await app.close();
});

describe('clip folders', () => {
  it('creates a named folder, adds, reorders and removes clips; deleting it keeps the clips', async () => {
    expect((await c.call('POST', `/teams/${team.id}/folders`, { name: '  ' })).status).toBe(400);
    const r = await c.call('POST', `/teams/${team.id}/folders`, { name: 'Press break', clipIds: [clipIds[1]] });
    expect(r.status).toBe(201);
    const id = r.body.folder.id;
    expect(r.body.folder.clips.map((x: { title: string }) => x.title)).toEqual(['Layup']);

    const add = await c.call('POST', `/folders/${id}/clips`, { clipIds: [clipIds[0], clipIds[1], clipIds[2]] });
    expect(add.body.added).toBe(2); // the one already there is not doubled
    expect(add.body.folder.clips.map((x: { title: string }) => x.title)).toEqual(['Layup', 'Steal', 'Block']);

    const list = await c.call('GET', `/teams/${team.id}/folders`);
    expect(list.body.folders).toEqual([expect.objectContaining({ name: 'Press break', clipCount: 3, durationMs: 9000 })]);

    expect((await c.call('PUT', `/folders/${id}/order`, { clipIds: [clipIds[2], clipIds[0]] })).status).toBe(400);
    const ord = await c.call('PUT', `/folders/${id}/order`, { clipIds: [clipIds[2], clipIds[0], clipIds[1]] });
    expect(ord.body.folder.clips.map((x: { title: string }) => x.title)).toEqual(['Block', 'Steal', 'Layup']);

    expect((await c.call('PATCH', `/folders/${id}`, { name: 'Press break — Q1' })).body.folder.name).toBe('Press break — Q1');
    expect((await c.call('DELETE', `/folders/${id}/clips/${clipIds[0]}`)).status).toBe(200);
    expect((await c.call('DELETE', `/folders/${id}/clips/${clipIds[0]}`)).status).toBe(404);
    expect((await c.call('GET', `/folders/${id}`)).body.folder.clips).toHaveLength(2);

    expect((await c.call('DELETE', `/folders/${id}`)).status).toBe(200);
    expect((await c.call('GET', `/folders/${id}`)).status).toBe(404);
    expect((await c.call('GET', `/teams/${team.id}/clips?videoId=${videoId}`)).body.clips).toHaveLength(3);
  });

  it('keeps other teams out', async () => {
    const f = (await c.call('POST', `/teams/${team.id}/folders`, { name: 'Private' })).body.folder;
    const other = await makeClient(app);
    const theirs = await makeTeam(other, 'Hawks');
    expect((await other.call('GET', `/folders/${f.id}`)).status).toBe(404);
    expect((await other.call('PATCH', `/folders/${f.id}`, { name: 'x' })).status).toBe(404);
    expect((await other.call('GET', `/teams/${team.id}/folders`)).status).toBe(404);
    // Their own folder cannot take our clips.
    expect((await other.call('POST', `/teams/${theirs.id}/folders`, { name: 'Steal it', clipIds: [clipIds[0]] })).status).toBe(400);
    expect((await other.call('POST', `/teams/${theirs.id}/shares`, { kind: 'clip', clipId: clipIds[0] })).status).toBe(400);
    expect((await other.call('POST', `/teams/${team.id}/shares`, { kind: 'clip', clipId: clipIds[0] })).status).toBe(404);
  });
});

describe('share links', () => {
  it('shares one clip: public page and video work without signing in, only for the clip range', async () => {
    const r = await c.call('POST', `/teams/${team.id}/shares`, { kind: 'clip', clipId: clipIds[0], expiresInDays: 1 });
    expect(r.status).toBe(201);
    expect(r.body.share.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.body.share.path).toBe(`/s/${r.body.share.token}`);
    expect(r.body.share).not.toHaveProperty('fileKey');
    await waitShare(r.body.share.id, 'ready');
    const token = r.body.share.token as string;

    const meta = await pub(`/shares/${token}`);
    expect(meta.statusCode).toBe(200);
    expect(meta.headers['x-robots-tag']).toContain('noindex');
    const m = JSON.parse(meta.body).share;
    expect(m).toMatchObject({ title: 'Steal', status: 'ready', durationMs: 3000, chapters: [{ title: 'Steal', startMs: 0, endMs: 3000 }] });
    expect(m).not.toHaveProperty('items'); // no video ids or game positions leak

    const vid = await pub(`/shares/${token}/video`);
    expect(vid.statusCode).toBe(200);
    expect(vid.headers['content-type']).toBe('video/mp4');
    const file = path.join(fixtures, 'shared.mp4');
    writeFileSync(file, vid.rawPayload);
    const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString());
    expect(dur).toBeGreaterThan(2.7);
    expect(dur).toBeLessThan(3.4); // the 3 s clip, not the 20 s game

    const part = await pub(`/shares/${token}/video`, { range: 'bytes=0-99' });
    expect(part.statusCode).toBe(206);
    const dl = await pub(`/shares/${token}/video?download=1`);
    expect(dl.headers['content-disposition']).toContain('attachment; filename="Steal.mp4"');

    // Revoke: the link stops at once.
    expect((await c.call('DELETE', `/shares/${r.body.share.id}`)).body.share.active).toBe(false);
    expect((await pub(`/shares/${token}`)).statusCode).toBe(404);
    expect((await pub(`/shares/${token}/video`)).statusCode).toBe(404);
  });

  it('shares a folder as one video with chapters, frozen at the time of sharing', async () => {
    const f = (await c.call('POST', `/teams/${team.id}/folders`, { name: 'For the parents', clipIds: [clipIds[2], clipIds[0]] })).body.folder;
    const empty = (await c.call('POST', `/teams/${team.id}/folders`, { name: 'Empty' })).body.folder;
    expect((await c.call('POST', `/teams/${team.id}/shares`, { kind: 'folder', folderId: empty.id })).status).toBe(400);
    expect((await c.call('POST', `/teams/${team.id}/shares`, { kind: 'folder', folderId: f.id, expiresInDays: 3 })).status).toBe(400);

    const r = await c.call('POST', `/teams/${team.id}/shares`, { kind: 'folder', folderId: f.id, expiresInDays: 30 });
    expect(r.status).toBe(201);
    const token = r.body.share.token;
    await c.call('POST', `/folders/${f.id}/clips`, { clipIds: [clipIds[1]] }); // after the link was made
    await waitShare(r.body.share.id, 'ready');
    const m = JSON.parse((await pub(`/shares/${token}`)).body).share;
    expect(m.title).toBe('For the parents');
    expect(m.chapters).toEqual([{ title: 'Block', startMs: 0, endMs: 3000 }, { title: 'Steal', startMs: 3000, endMs: 6000 }]);

    const list = await c.call('GET', `/teams/${team.id}/shares`);
    expect(list.body.shares.find((s: { id: string }) => s.id === r.body.share.id)).toMatchObject({ kind: 'folder', status: 'ready', active: true });
  });

  it('expired and unknown links are not found, and the file is removed', async () => {
    const r = await c.call('POST', `/teams/${team.id}/shares`, { kind: 'clip', clipId: clipIds[1], expiresInDays: 1 });
    await waitShare(r.body.share.id, 'ready');
    const { createDb } = await import('../src/db/client.ts');
    const { TEST_DB } = await import('./global-setup.ts');
    const { db, sql } = createDb(TEST_DB);
    const { shareLinks } = await import('../src/db/schema.ts');
    const { eq } = await import('drizzle-orm');
    await db.update(shareLinks).set({ expiresAt: new Date(Date.now() - 1000).toISOString() }).where(eq(shareLinks.id, r.body.share.id));
    expect((await pub(`/shares/${r.body.share.token}`)).statusCode).toBe(404);
    const row = await db.query.shareLinks.findFirst({ where: eq(shareLinks.id, r.body.share.id) });
    expect(row!.fileKey).toBeNull();
    await sql.end();
    expect((await pub(`/shares/${'A'.repeat(43)}`)).statusCode).toBe(404);
    expect((await pub('/shares/short')).statusCode).toBe(400);
  });
});
