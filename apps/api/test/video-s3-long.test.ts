import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error s3rver ships without type declarations
import S3rver from 's3rver';
import { S3Client, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { makeApp, makeClient, makeTeam, type App } from './helpers.ts';
import { ffmpeg, sha, uploadFile, waitForStatus } from './video-helpers.ts';

const fixtures = mkdtempSync(path.join(os.tmpdir(), 'hoopiq-fx-'));
const PART = 256 * 1024;

describe('S3-compatible storage', () => {
  let server: { run(): Promise<{ port: number }>; close(): Promise<void> };
  let app: App;
  let s3: S3Client;
  const bucket = 'hoopiq-test';

  beforeAll(async () => {
    server = new S3rver({ port: 0, address: '127.0.0.1', silent: true, directory: mkdtempSync(path.join(os.tmpdir(), 's3rver-')), configureBuckets: [{ name: bucket }] });
    const { port } = await server.run();
    const s3cfg = { endpoint: `http://127.0.0.1:${port}`, region: 'us-east-1', bucket, accessKeyId: 'S3RVER', secretAccessKey: 'S3RVER', forcePathStyle: true };
    s3 = new S3Client({ endpoint: s3cfg.endpoint, region: s3cfg.region, forcePathStyle: true, credentials: { accessKeyId: 'S3RVER', secretAccessKey: 'S3RVER' } });
    app = await makeApp({
      storageDriver: 's3', s3: s3cfg, videoDir: mkdtempSync(path.join(os.tmpdir(), 'hoopiq-s3stage-')),
      uploadPartBytes: PART, videoWorker: 'embedded', queuePrefix: `hoopiq-test-${randomUUID()}`,
    });
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=15:duration=8', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(fixtures, 's3.mp4')]);
  }, 60_000);
  afterAll(async () => {
    await app.videoDeps.queue.queue.obliterate({ force: true }).catch(() => {});
    await app.close();
    await server.close();
  });

  it('stores privately, processes from a presigned URL, streams by redirect and deletes every object', async () => {
    const c = await makeClient(app);
    const team = await makeTeam(c);
    const { id, buf } = await uploadFile(app, c, team.id, path.join(fixtures, 's3.mp4'), PART);
    const done = await waitForStatus(c, id, 'ready');
    expect(Math.abs(done.video.durationMs - 8000)).toBeLessThan(200);
    expect(done.video.hasSprite).toBe(true);

    const prefix = `teams/${team.id}/videos/${id}/`;
    const keys = async () => ((await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix }))).Contents ?? []).map((o) => o.Key).sort();
    expect(await keys()).toEqual([`${prefix}original.mp4`, `${prefix}poster.jpg`, `${prefix}sprite.jpg`]);

    // The API checks access, then redirects to a short-lived signed URL (the bucket itself is private).
    const res = await app.inject({ method: 'GET', url: `/api/videos/${id}/stream`, cookies: { hoopiq_session: c.cookie } });
    expect(res.statusCode).toBe(302);
    const url = res.headers.location as string;
    expect(url).toContain('X-Amz-Signature');
    const ranged = await fetch(url, { headers: { range: 'bytes=0-1023' } });
    expect(ranged.status).toBe(206);
    expect(sha(Buffer.from(await ranged.arrayBuffer()))).toBe(sha(buf.subarray(0, 1024)));
    const whole = await fetch(url);
    expect(sha(Buffer.from(await whole.arrayBuffer()))).toBe(sha(buf));
    // (Bucket privacy itself is enforced by the real provider's policy; s3rver does not model ACLs.)

    expect((await c.call('DELETE', `/videos/${id}`, { confirm: true })).status).toBe(200);
    expect(await keys()).toEqual([]);
  });
});

describe('full-length recordings', () => {
  let app: App;
  beforeAll(async () => {
    app = await makeApp({ videoDir: mkdtempSync(path.join(os.tmpdir(), 'hoopiq-long-')), uploadPartBytes: 1024 * 1024, videoWorker: 'embedded', queuePrefix: `hoopiq-test-${randomUUID()}` });
    // A 2-hour game (tiny resolution so the test stays quick): the pipeline must handle it end to end.
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=128x72:rate=2:duration=7200', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '45', '-g', '20', '-pix_fmt', 'yuv420p', path.join(fixtures, 'two-hours.mp4')]);
  }, 180_000);
  afterAll(async () => {
    await app.videoDeps.queue.queue.obliterate({ force: true }).catch(() => {});
    await app.close();
  });

  it('processes a 2-hour recording: metadata, thumbnails across the game, 5-minute segments', async () => {
    const c = await makeClient(app);
    const team = await makeTeam(c);
    const { id } = await uploadFile(app, c, team.id, path.join(fixtures, 'two-hours.mp4'), 1024 * 1024);
    const done = await waitForStatus(c, id, 'ready', 240_000);
    expect(Math.abs(done.video.durationMs - 7_200_000)).toBeLessThan(1000);
    expect(done.video.sprite).toMatchObject({ count: 100, cols: 10, rows: 10, intervalMs: 72_000 });
    expect(done.segmentCount).toBe(24);
    expect(done.video.breakSuggestions).toEqual([]);
  }, 300_000);
});

describe('worker resilience', () => {
  it('re-delivers saved jobs the queue lost, and retries transient failures before failing clearly', async () => {
    const { startVideoWorker } = await import('../src/video/worker.ts');
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=10:duration=4', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '5', '-pix_fmt', 'yuv420p', path.join(fixtures, 'resilience.mp4')]);
    // API without a worker: the job is saved and queued, but nothing processes it.
    const app = await makeApp({ videoDir: mkdtempSync(path.join(os.tmpdir(), 'hoopiq-res-')), uploadPartBytes: PART, queuePrefix: `hoopiq-test-${randomUUID()}` });
    try {
      const c = await makeClient(app);
      const team = await makeTeam(c);
      const { id } = await uploadFile(app, c, team.id, path.join(fixtures, 'resilience.mp4'), PART);
      expect((await c.call('GET', `/videos/${id}`)).body.job.status).toBe('queued');
      await app.videoDeps.queue.queue.obliterate({ force: true }); // Redis lost everything
      const worker = await startVideoWorker(app.videoDeps, app.videoDeps.queue, () => {});
      await waitForStatus(c, id, 'ready');
      await worker.close();

      // A missing tool is a setup problem, not a bad file: retried with backoff, then reported.
      const broken = { ...app.videoDeps, config: { ...app.videoDeps.config, ffprobePath: '/nonexistent/ffprobe' } };
      const w2 = await startVideoWorker(broken, app.videoDeps.queue, () => {});
      const second = await uploadFile(app, c, team.id, path.join(fixtures, 'resilience.mp4'), PART);
      let sawRetry = false;
      const until = Date.now() + 60_000;
      let body;
      for (;;) {
        body = (await c.call('GET', `/videos/${second.id}`)).body;
        if (body.job?.error?.includes('Retrying automatically')) sawRetry = true;
        if (body.video.status === 'failed' || Date.now() > until) break;
        await new Promise((r) => setTimeout(r, 200));
      }
      await w2.close();
      expect(sawRetry).toBe(true);
      expect([body.video.status, body.job.attempts]).toEqual(['failed', 3]);
      expect(body.video.error).toMatch(/Could not run \/nonexistent\/ffprobe/);
    } finally {
      await app.videoDeps.queue.queue.obliterate({ force: true }).catch(() => {});
      await app.close();
    }
  }, 90_000);
});
