import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gameEventSchema, type SyncOpInput } from '@hoopiq/shared';
import { makeApp, makeClient, makeTeam, type App } from './helpers.ts';

const PART = 64 * 1024;
const fixtures = mkdtempSync(path.join(os.tmpdir(), 'hoopiq-fixtures-'));
const videoDir = mkdtempSync(path.join(os.tmpdir(), 'hoopiq-videos-'));

/** Generate real recordings with ffmpeg (small, but genuine MP4/MOV files). */
function ffmpeg(args: string[]) { execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...args]); }
function makeFixtures() {
  const x264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '40', '-pix_fmt', 'yuv420p', '-g', '15'];
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=15:duration=12', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=12',
    ...x264, '-c:a', 'aac', '-shortest', '-metadata', 'creation_time=2026-11-20T19:00:00Z', path.join(fixtures, 'short.mp4')]);
  // 30 s play, 30 s black + silent (a stoppage), 30 s play.
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=30', '-f', 'lavfi', '-i', 'color=black:size=160x120:rate=10:duration=30',
    '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=30',
    '-f', 'lavfi', '-i', 'sine=frequency=300:duration=30', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=30', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=30',
    '-filter_complex', '[0:v][3:a][1:v][4:a][2:v][5:a]concat=n=3:v=1:a=1[v][a]', '-map', '[v]', '-map', '[a]',
    ...x264, '-c:a', 'aac', path.join(fixtures, 'breaks.mov')]);
  // MPEG-4 Part 2 video: valid MP4 that browsers will not play, so a playback copy is needed.
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=15:duration=6', '-c:v', 'mpeg4', '-q:v', '20', path.join(fixtures, 'mpeg4.mp4')]);
}

let app: App;
let c: Awaited<ReturnType<typeof makeClient>>;
let team: { id: string; currentSeasonId: string };

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
async function putPart(videoId: string, n: number, body: Buffer, hash = sha(body)) {
  const r = await app.inject({
    method: 'PUT', url: `/api/videos/${videoId}/parts/${n}`, payload: body,
    headers: { 'content-type': 'application/octet-stream', 'x-part-sha256': hash }, cookies: { hoopiq_session: c.cookie },
  });
  return { status: r.statusCode, body: JSON.parse(r.body) };
}
function startUpload(file: string, extra: Record<string, unknown> = {}) {
  const buf = readFileSync(path.join(fixtures, file));
  return c.call('POST', `/teams/${team.id}/videos`, {
    filename: file, size: buf.length, contentType: file.endsWith('.mov') ? 'video/quicktime' : 'video/mp4',
    lastModified: 1_700_000_000_000, consent: true, ...extra,
  }).then((r) => ({ ...r, buf }));
}
async function uploadAll(file: string, extra: Record<string, unknown> = {}) {
  const r = await startUpload(file, extra);
  expect(r.status).toBe(201);
  const id = r.body.video.id as string;
  for (let n = 1; n <= r.body.upload.partCount; n++) {
    const p = await putPart(id, n, r.buf.subarray((n - 1) * PART, n * PART));
    expect(p.status).toBe(200);
  }
  expect((await c.call('POST', `/videos/${id}/complete`)).status).toBe(202);
  return { id, buf: r.buf };
}
async function waitFor(id: string, status: 'ready' | 'failed', ms = 60_000) {
  const until = Date.now() + ms;
  for (;;) {
    const r = await c.call('GET', `/videos/${id}`);
    if (r.body.video.status === status) return r.body;
    if (Date.now() > until) throw new Error(`timed out: ${JSON.stringify(r.body.video.status)} ${JSON.stringify(r.body.job)}`);
    await new Promise((res) => setTimeout(res, 250));
  }
}
const get = (url: string, headers: Record<string, string> = {}) =>
  app.inject({ method: 'GET', url: `/api${url}`, headers, cookies: { hoopiq_session: c.cookie } });

beforeAll(async () => {
  makeFixtures();
  app = await makeApp({
    videoDir, uploadPartBytes: PART, videoWorker: 'embedded', segmentSeconds: 5, breakMinSeconds: 20,
    maxVideoBytes: 50 * 1024 ** 2, teamStorageQuotaBytes: 60 * 1024 ** 2, queuePrefix: `hoopiq-test-${randomUUID()}`,
  });
  c = await makeClient(app);
  team = await makeTeam(c);
}, 60_000);
afterAll(async () => {
  await app.videoDeps.queue.queue.obliterate({ force: true }).catch(() => {});
  await app.close();
});

describe('video uploads', () => {
  it('validates type, consent, size and quota', async () => {
    const base = { filename: 'game.mp4', size: 1000, contentType: 'video/mp4', lastModified: 1, consent: true };
    expect((await c.call('POST', `/teams/${team.id}/videos`, { ...base, filename: 'game.avi' })).status).toBe(400);
    expect((await c.call('POST', `/teams/${team.id}/videos`, { ...base, contentType: 'video/x-msvideo' })).status).toBe(400);
    const noConsent = await c.call('POST', `/teams/${team.id}/videos`, { ...base, consent: false });
    expect(noConsent.status).toBe(400);
    expect(noConsent.body.message).toMatch(/permission/);
    const big = await c.call('POST', `/teams/${team.id}/videos`, { ...base, size: 51 * 1024 ** 2 });
    expect([big.status, big.body.error]).toEqual([413, 'too_large']);
    // Quota counts every stored or in-progress upload.
    const first = await c.call('POST', `/teams/${team.id}/videos`, { ...base, filename: 'q1.mp4', size: 40 * 1024 ** 2, lastModified: 2 });
    expect(first.status).toBe(201);
    const second = await c.call('POST', `/teams/${team.id}/videos`, { ...base, filename: 'q2.mp4', size: 30 * 1024 ** 2, lastModified: 3 });
    expect([second.status, second.body.error]).toEqual([413, 'quota_exceeded']);
    expect((await c.call('DELETE', `/videos/${first.body.video.id}`, { confirm: true })).status).toBe(200);
  });

  it('hides other teams’ videos', async () => {
    const r = await startUpload('short.mp4', { lastModified: 42 });
    const other = await makeClient(app);
    expect((await other.call('GET', `/videos/${r.body.video.id}`)).status).toBe(404);
    expect((await other.call('GET', `/teams/${team.id}/videos`)).status).toBe(404);
    expect((await other.call('POST', `/teams/${team.id}/videos`, { filename: 'x.mp4', size: 10, consent: true })).status).toBe(404);
    await c.call('DELETE', `/videos/${r.body.video.id}`, { confirm: true });
  });

  it('rejects files that are not MP4/MOV video and damaged parts', async () => {
    const r = await c.call('POST', `/teams/${team.id}/videos`, { filename: 'fake.mp4', size: 100, lastModified: 5, consent: true });
    const junk = Buffer.alloc(100, 7);
    const p = await putPart(r.body.video.id, 1, junk);
    expect([p.status, p.body.error]).toEqual([415, 'unsupported_media']);
    const real = await startUpload('short.mp4', { lastModified: 6 });
    const part = real.buf.subarray(0, PART);
    expect((await putPart(real.body.video.id, 1, part, sha(Buffer.from('other')))).body.error).toBe('checksum_mismatch');
    expect((await putPart(real.body.video.id, 1, part.subarray(0, 100))).status).toBe(400); // wrong size
    expect((await putPart(real.body.video.id, 999, part)).status).toBe(400); // out of range
    expect((await c.call('GET', `/videos/${real.body.video.id}`)).body.upload.uploadedParts).toEqual([]);
    for (const id of [r.body.video.id, real.body.video.id]) await c.call('DELETE', `/videos/${id}`, { confirm: true });
  });

  it('resumes an interrupted upload, then processes it: metadata, thumbnails, segments, streaming', async () => {
    const r = await startUpload('short.mp4', { title: 'Hawks game' });
    const id = r.body.video.id;
    const count = r.body.upload.partCount;
    expect(count).toBeGreaterThan(2);
    // Parts can arrive out of order; the upload is "interrupted" after two of them.
    expect((await putPart(id, 2, r.buf.subarray(PART, 2 * PART))).status).toBe(200);
    expect((await putPart(id, 1, r.buf.subarray(0, PART))).status).toBe(200);
    const early = await c.call('POST', `/videos/${id}/complete`);
    expect([early.status, early.body.error]).toEqual([409, 'incomplete']);

    // Re-selecting the same file (name + size + modified time) resumes with the received parts.
    const again = await startUpload('short.mp4');
    expect([again.status, again.body.resumed, again.body.video.id]).toEqual([200, true, id]);
    expect(again.body.upload.uploadedParts).toEqual([1, 2]);
    for (let n = 3; n <= count; n++) await putPart(id, n, r.buf.subarray((n - 1) * PART, n * PART));
    // Re-sending a part is harmless.
    expect((await putPart(id, 1, r.buf.subarray(0, PART))).status).toBe(200);
    expect((await c.call('POST', `/videos/${id}/complete`)).status).toBe(202);
    expect((await c.call('POST', `/videos/${id}/complete`)).status).toBe(409);

    const done = await waitFor(id, 'ready');
    const v = done.video;
    expect(v.title).toBe('Hawks game');
    expect(Math.abs(v.durationMs - 12000)).toBeLessThan(200);
    expect([v.width, v.height, v.videoCodec, v.audioCodec]).toEqual([320, 240, 'h264', 'aac']);
    expect(v.recordedAt).toBe('2026-11-20T19:00:00.000Z');
    expect(v.videoStartAt).toBe('2026-11-20T19:00:00.000Z');
    expect([v.hasPoster, v.hasSprite, v.hasPlaybackCopy]).toEqual([true, true, false]); // H.264 plays as-is: no re-encode
    expect(v.sprite.count).toBe(2);
    expect(v.storageKey).toBeUndefined(); // never exposed
    expect(done.segmentCount).toBe(3); // 12 s in 5 s segments
    expect([done.job.status, done.job.stage, done.job.progress]).toEqual(['complete', 'complete', 1]);
    expect(v.breakSuggestions).toEqual([]); // continuous play: no invented breaks

    // The stored original is byte-identical to the upload; staging is cleaned up.
    const stored = path.join(videoDir, 'objects', 'teams', team.id, 'videos', id, 'original.mp4');
    expect(sha(readFileSync(stored))).toBe(sha(r.buf));
    expect(existsSync(path.join(videoDir, 'staging', id))).toBe(false);

    const range = await get(`/videos/${id}/stream`, { range: 'bytes=100-199' });
    expect(range.statusCode).toBe(206);
    expect(range.headers['content-range']).toBe(`bytes 100-199/${r.buf.length}`);
    expect(range.rawPayload.equals(r.buf.subarray(100, 200))).toBe(true);
    expect((await get(`/videos/${id}/stream`, { range: `bytes=${r.buf.length + 5}-` })).statusCode).toBe(416);
    const full = await get(`/videos/${id}/stream`);
    expect([full.statusCode, full.headers['content-type']]).toEqual([200, 'video/mp4']);
    const poster = await get(`/videos/${id}/poster.jpg`);
    expect([poster.statusCode, poster.headers['content-type'], poster.rawPayload.subarray(0, 2).toString('hex')]).toEqual([200, 'image/jpeg', 'ffd8']);
    expect((await get(`/videos/${id}/sprite.jpg`)).statusCode).toBe(200);
    const dl = await get(`/videos/${id}/original`);
    expect(dl.headers['content-disposition']).toBe('attachment; filename="short.mp4"');

    const list = await c.call('GET', `/teams/${team.id}/videos`);
    expect(list.body.videos[0]).toMatchObject({ id, status: 'ready', job: { status: 'complete' } });
    const storage = await c.call('GET', `/teams/${team.id}/storage`);
    expect(storage.body.usedBytes).toBe(r.buf.length);
  });

  it('suggests a break where the picture goes black, but never labels quarters by itself', async () => {
    const { id } = await uploadAll('breaks.mov');
    const done = await waitFor(id, 'ready');
    const s = done.video.breakSuggestions;
    expect(s).toHaveLength(1);
    expect(Math.abs(s[0].startMs - 30000)).toBeLessThan(1500);
    expect(Math.abs(s[0].endMs - 60000)).toBeLessThan(1500);
    expect(s[0].signals).toContain('black');
    expect(s[0].signals).toContain('silent');
    expect(done.periods).toEqual([]);
  });

  it('makes a browser playback copy only when the original cannot play, keeping the original', async () => {
    const { id, buf } = await uploadAll('mpeg4.mp4');
    const done = await waitFor(id, 'ready');
    expect([done.video.videoCodec, done.video.hasPlaybackCopy]).toEqual(['mpeg4', true]);
    const dir = path.join(videoDir, 'objects', 'teams', team.id, 'videos', id);
    expect(readdirSync(dir).sort()).toEqual(['original.mp4', 'playback.mp4', 'poster.jpg', 'sprite.jpg']);
    expect(sha(readFileSync(path.join(dir, 'original.mp4')))).toBe(sha(buf));
    const probe = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', path.join(dir, 'playback.mp4')]).toString().trim();
    expect(probe).toBe('h264');
  });

  it('fails a corrupt recording with a clear error and allows retry', async () => {
    // Looks like an MP4 (ftyp header) but the rest is garbage.
    const head = Buffer.from('000000186674797069736f6d0000020069736f6d69736f32', 'hex');
    const buf = Buffer.concat([head, Buffer.alloc(5000, 1)]);
    const r = await c.call('POST', `/teams/${team.id}/videos`, { filename: 'broken.mp4', size: buf.length, lastModified: 9, consent: true });
    const id = r.body.video.id;
    expect((await putPart(id, 1, buf)).status).toBe(200);
    await c.call('POST', `/videos/${id}/complete`);
    const failed = await waitFor(id, 'failed');
    expect(failed.video.error).toMatch(/could not be read as a video/);
    expect([failed.job.status, failed.job.attempts]).toEqual(['failed', 1]); // not retried pointlessly
    const retry = await c.call('POST', `/videos/${id}/retry`);
    expect(retry.status).toBe(202);
    const again = await waitFor(id, 'failed');
    expect(again.job.id).not.toBe(failed.job.id);
    expect((await c.call('POST', `/videos/${(await startUpload('short.mp4', { lastModified: 77 })).body.video.id}/retry`)).status).toBe(409);
  });
});

describe('quarters, timeline and deletion', () => {
  let videoId = '';
  let gameId = '';
  beforeAll(async () => {
    const list = await c.call('GET', `/teams/${team.id}/videos`);
    videoId = list.body.videos.find((v: { originalFilename: string; status: string }) => v.originalFilename === 'short.mp4' && v.status === 'ready').id;
    gameId = randomUUID();
    const t0 = Date.parse('2026-11-20T19:00:00Z');
    const op = <const T extends object>(o: T) => ({ opId: randomUUID(), createdAt: new Date().toISOString(), ...o });
    const ev = (type: 'FG2_MADE' | 'TOV' | 'OPP_SCORE', atMs: number, extra = {}) =>
      op({ kind: 'event.record' as const, event: gameEventSchema.parse({ id: randomUUID(), gameId, type, playerId: null, period: 1, clockMs: 400000, recordedAt: new Date(t0 + atMs).toISOString(), team: type === 'OPP_SCORE' ? 'opp' : null, ...extra }) });
    const ops: SyncOpInput[] = [
      op({ kind: 'game.create' as const, game: { id: gameId, teamId: team.id, seasonId: team.currentSeasonId, opponent: 'Hawks', scheduledAt: '2026-11-20T19:00:00.000Z', settings: { periods: 4, periodMinutes: 8, overtimeMinutes: 4, foulLimit: 5 }, roster: [] } }),
      ev('TOV', 3000, { turnoverType: 'bad_pass' }), ev('OPP_SCORE', 8000, { value: 2 }), ev('TOV', 60_000, { turnoverType: 'traveling' }),
    ];
    const r = await c.call('POST', '/sync', { ops });
    for (const x of r.body.results) expect(x.status).toBe('applied');
  });

  it('links a game and places tracked events on the timeline from the recording start time', async () => {
    const v = (await c.call('GET', `/videos/${videoId}`)).body.video;
    const stale = await c.call('PATCH', `/videos/${videoId}`, { version: v.version + 5, gameId });
    expect(stale.status).toBe(409);
    const linked = await c.call('PATCH', `/videos/${videoId}`, { version: v.version, gameId });
    expect(linked.status).toBe(200);
    let tl = (await c.call('GET', `/videos/${videoId}/timeline`)).body;
    expect(tl.events.map((e: { videoMs: number }) => e.videoMs)).toEqual([3000, 8000]);
    expect(tl.events[0]).toMatchObject({ type: 'TOV', placement: 'aligned' });
    expect(tl.eventsOutsideVideo).toBe(1); // the 60 s event is past the end of a 12 s clip
    // Align: the play the coach sees at 5 s is the one tracked at 3 s, so the video started 2 s earlier.
    await c.call('PATCH', `/videos/${videoId}`, { version: linked.body.video.version, videoStartAt: '2026-11-20T18:59:58.000Z' });
    tl = (await c.call('GET', `/videos/${videoId}/timeline`)).body;
    expect(tl.events.map((e: { videoMs: number }) => e.videoMs)).toEqual([5000, 10000]);
  });

  it('stores manually labelled quarters and rejects impossible ones', async () => {
    const bad = [
      [{ period: 1, startMs: 0, endMs: 6000 }, { period: 2, startMs: 5000, endMs: 9000 }],
      [{ period: 1, startMs: 0, endMs: 60_000 }],
      [{ period: 2, startMs: 1000, endMs: 2000 }, { period: 1, startMs: 3000, endMs: 4000 }],
      [{ period: 1, startMs: 4000, endMs: 3000 }],
    ];
    for (const periods of bad) expect((await c.call('PUT', `/videos/${videoId}/periods`, { periods })).status).toBe(400);
    const ok = await c.call('PUT', `/videos/${videoId}/periods`, { periods: [{ period: 1, startMs: 0, endMs: 5500 }, { period: 2, startMs: 6000, endMs: null }] });
    expect(ok.status).toBe(200);
    expect(ok.body.periods.map((p: { period: number; endMs: number | null }) => [p.period, p.endMs])).toEqual([[1, 5500], [2, null]]);
    expect((await c.call('GET', `/videos/${videoId}/timeline`)).body.periods).toHaveLength(2);
  });

  it('keeps timestamp notes on the timeline, and deleting the video keeps the notes', async () => {
    const noteId = randomUUID();
    const r = await c.call('POST', '/sync', { ops: [{ opId: randomUUID(), createdAt: new Date().toISOString(), kind: 'note.create', note: {
      id: noteId, teamId: team.id, body: 'Late closeout on the wing', noteDate: '2026-11-20', category: 'defense', videoId, videoMs: 4200,
    } }] });
    expect(r.body.results[0].status).toBe('applied');
    const half = await c.call('POST', '/sync', { ops: [{ opId: randomUUID(), createdAt: new Date().toISOString(), kind: 'note.create', note: {
      id: randomUUID(), teamId: team.id, body: 'x', noteDate: '2026-11-20', videoId,
    } }] });
    expect(half.body.results[0].status).toBe('rejected');
    expect((await c.call('GET', `/videos/${videoId}/timeline`)).body.notes).toMatchObject([{ id: noteId, videoMs: 4200 }]);
    expect((await c.call('GET', `/teams/${team.id}/notes?videoId=${videoId}`)).body.notes).toHaveLength(1);

    expect((await c.call('DELETE', `/videos/${videoId}`, {})).status).toBe(400);
    const del = await c.call('DELETE', `/videos/${videoId}`, { confirm: true });
    expect(del.body).toEqual({ deleted: true, notesUnlinked: 1 });
    expect(existsSync(path.join(videoDir, 'objects', 'teams', team.id, 'videos', videoId))).toBe(false);
    expect((await c.call('GET', `/videos/${videoId}`)).status).toBe(404);
    const notes = (await c.call('GET', `/teams/${team.id}/notes`)).body.notes;
    expect(notes.find((n: { id: string }) => n.id === noteId)).toMatchObject({ body: 'Late closeout on the wing', videoId: null });
  });
});
