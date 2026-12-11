import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { and, asc, eq } from 'drizzle-orm';
import type { DB } from '../db/client.ts';
import type { AppConfig } from '../app.ts';
import { videos, videoJobs, videoUploadParts, videoSegments, type SpriteInfo } from '../db/schema.ts';
import { stagingDir, type Storage } from './storage.ts';
import { run, parseProbe, browserPlayable, parseDetections, suggestBreaks, ToolError, type ProbeResult } from './ffmpeg.ts';

export interface WorkerDeps { db: DB; config: AppConfig; storage: Storage }

/** The video (or its job) was deleted while processing: stop quietly. */
class VideoGone extends Error {}
/** The file itself is the problem (not a video, corrupt): retrying will not help. */
export class PermanentError extends Error {}

export type Stage = 'queued' | 'storing' | 'probing' | 'thumbnails' | 'segments' | 'proxy' | 'breaks' | 'complete';

const fileExists = (f: string) => stat(f).then((s) => s.size > 0, () => false);

export const videoPrefix = (teamId: string, videoId: string) => `teams/${teamId}/videos/${videoId}/`;

/** Human-readable reason from an ffmpeg failure: the last meaningful log line. */
function describe(e: unknown): string {
  if (e instanceof ToolError) {
    const line = e.stderr.split('\n').map((l) => l.trim()).filter(Boolean).pop();
    return line ? `${e.message}: ${line.slice(0, 300)}` : e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

/**
 * Run one processing attempt for a video job. Every stage is idempotent, so a retry (or a worker
 * that crashed half-way) simply starts again; the stored original is never re-uploaded or altered.
 */
export async function processVideo(deps: WorkerDeps, jobId: string, attempt: number, maxAttempts: number) {
  const { db } = deps;
  const job = await db.query.videoJobs.findFirst({ where: eq(videoJobs.id, jobId) });
  if (!job) return; // deleted with its video
  const owner = await db.query.videos.findFirst({ where: eq(videos.id, job.videoId), columns: { teamId: true } });
  if (!owner) return;
  const startedAt = Date.now();
  await db.update(videoJobs).set({
    status: 'running', attempts: attempt, startedAt: new Date(startedAt).toISOString(), error: null, etaSeconds: null,
    updatedAt: new Date().toISOString(),
  }).where(eq(videoJobs.id, jobId));
  await db.update(videos).set({ status: 'processing', error: null, updatedAt: new Date().toISOString() }).where(eq(videos.id, job.videoId));

  const work = await mkdtemp(path.join(os.tmpdir(), 'hoopiq-job-'));
  try {
    await runStages(deps, jobId, job.videoId, work, startedAt);
  } catch (e) {
    if (e instanceof VideoGone) {
      // Deleted mid-way: remove anything this attempt wrote after the API cleaned up.
      await deps.storage.deletePrefix(videoPrefix(owner.teamId, job.videoId));
      await rm(stagingDir(deps.config, job.videoId), { recursive: true, force: true });
      return;
    }
    const message = describe(e);
    const final = e instanceof PermanentError || attempt >= maxAttempts;
    const now = new Date().toISOString();
    await db.update(videoJobs).set({
      status: final ? 'failed' : 'queued',
      error: final ? message : `Attempt ${attempt} of ${maxAttempts} failed (${message}). Retrying automatically.`,
      etaSeconds: null, finishedAt: final ? now : null, updatedAt: now,
    }).where(eq(videoJobs.id, jobId));
    if (final) await db.update(videos).set({ status: 'failed', error: message, updatedAt: now }).where(eq(videos.id, job.videoId));
    throw e;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function runStages(deps: WorkerDeps, jobId: string, videoId: string, work: string, startedAt: number) {
  const { db, config, storage } = deps;
  const load = async () => {
    const v = await db.query.videos.findFirst({ where: eq(videos.id, videoId) });
    if (!v) throw new VideoGone();
    return v;
  };
  let video = await load();
  const prefix = videoPrefix(video.teamId, video.id);

  // Progress: each stage owns a share of the bar; ffmpeg reports progress within a stage.
  const plan: [Stage, number][] = [];
  if (!video.storageKey) plan.push(['storing', 2]);
  plan.push(['probing', 0.2], ['thumbnails', 1], ['segments', 0.1], ['proxy', 0], ['breaks', 3]);
  let weights = new Map(plan);
  let done = 0;
  let stage: Stage = 'queued';
  let lastWrite = 0;
  const total = () => [...weights.values()].reduce((a, b) => a + b, 0);
  const report = async (within: number, force = false) => {
    const now = Date.now();
    if (!force && now - lastWrite < 1000) return;
    lastWrite = now;
    const progress = Math.min(0.999, (done + (weights.get(stage) ?? 0) * within) / total());
    const elapsed = (now - startedAt) / 1000;
    const etaSeconds = progress > 0.03 && elapsed > 3 ? Math.round((elapsed * (1 - progress)) / progress) : null;
    const r = await db.update(videoJobs).set({ stage, progress, etaSeconds, updatedAt: new Date(now).toISOString() })
      .where(eq(videoJobs.id, jobId)).returning({ id: videoJobs.id });
    if (!r.length) throw new VideoGone();
  };
  const begin = async (s: Stage) => {
    if (stage !== 'queued') done += weights.get(stage) ?? 0;
    stage = s;
    await load(); // stop between stages if the video was deleted
    await report(0, true);
  };
  const tick = (f: number) => { void report(f).catch(() => {}); };

  // 1. Store the original: join the verified parts, in order, into private storage.
  if (!video.storageKey) {
    await begin('storing');
    const parts = await db.select().from(videoUploadParts).where(eq(videoUploadParts.videoId, videoId)).orderBy(asc(videoUploadParts.partNumber));
    if (parts.length !== video.partCount) throw new PermanentError(`Upload is incomplete: ${parts.length} of ${video.partCount} parts`);
    const dir = stagingDir(config, videoId);
    let copied = 0;
    const body = Readable.from((async function* () {
      for (const p of parts) {
        for await (const chunk of createReadStream(path.join(dir, `${p.partNumber}.part`))) {
          copied += (chunk as Buffer).length;
          tick(copied / video.sizeBytes);
          yield chunk as Buffer;
        }
      }
    })());
    const ext = /\.mov$/i.test(video.originalFilename) ? 'mov' : 'mp4';
    const key = `${prefix}original.${ext}`;
    const stored = await storage.putStream(key, body, video.contentType);
    if (stored !== video.sizeBytes) throw new Error(`Stored ${stored} bytes but expected ${video.sizeBytes}`);
    await db.update(videos).set({ storageKey: key, uploadedAt: new Date().toISOString() }).where(eq(videos.id, videoId));
    await db.delete(videoUploadParts).where(eq(videoUploadParts.videoId, videoId));
    await rm(dir, { recursive: true, force: true });
    video = await load();
  }
  const input = await storage.readerInput(video.storageKey!);

  // 2. Metadata.
  await begin('probing');
  let probe: ProbeResult;
  try {
    const { stdout } = await run(config.ffprobePath, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', input]);
    probe = parseProbe(stdout);
  } catch (e) {
    if (e instanceof ToolError && e.message.startsWith('Could not run')) throw e; // missing tool: retryable config problem
    throw new PermanentError(`This file could not be read as a video (${describe(e)})`);
  }
  const needProxy = config.videoProxy === 'always' || (config.videoProxy === 'auto' && !browserPlayable(probe));
  if (needProxy) weights = new Map([...weights].map(([k, w]) => [k, k === 'proxy' ? 4 : w]));
  await db.update(videos).set({
    durationMs: probe.durationMs, width: probe.width, height: probe.height, videoCodec: probe.videoCodec,
    audioCodec: probe.audioCodec, fps: probe.fps, recordedAt: probe.recordedAt,
    // Default alignment: the camera's own start time. The coach can correct it on the timeline.
    videoStartAt: video.videoStartAt ?? probe.recordedAt, updatedAt: new Date().toISOString(),
  }).where(eq(videos.id, videoId));
  const durSec = probe.durationMs / 1000;

  // 3. Poster frame and a contact sheet of thumbnails for scrubbing.
  await begin('thumbnails');
  const poster = path.join(work, 'poster.jpg');
  await run(config.ffmpegPath, ['-hide_banner', '-v', 'error', '-y', '-ss', String(Math.min(durSec * 0.1, 30)), '-i', input,
    '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', poster]);
  await storage.putFile(`${prefix}poster.jpg`, poster, 'image/jpeg');
  tick(0.3);
  const count = Math.max(1, Math.min(100, Math.ceil(durSec / 10)));
  const cols = Math.min(10, count);
  const rows = Math.ceil(count / cols);
  const tw = 160;
  const th = Math.max(2, Math.round((tw * probe.height) / probe.width / 2) * 2);
  const intervalMs = probe.durationMs / count;
  const sprite = path.join(work, 'sprite.jpg');
  const spriteArgs = (keyframesOnly: boolean) => ['-hide_banner', '-v', 'error', '-y', ...(keyframesOnly ? ['-skip_frame', 'nokey'] : []), '-i', input,
    '-vf', `fps=${1000 / intervalMs},scale=${tw}:${th},tile=${cols}x${rows}`, '-frames:v', '1', '-q:v', '5', sprite];
  // Keyframes only: fast even for a 2-hour 4K file, and exact enough for scrubbing previews.
  await run(config.ffmpegPath, spriteArgs(true));
  // Files with very few keyframes (short clips, some cameras) can yield no frames that way: decode fully.
  if (!(await fileExists(sprite))) await run(config.ffmpegPath, spriteArgs(false));
  if (!(await fileExists(sprite))) throw new Error('Could not extract thumbnails from the video');
  await storage.putFile(`${prefix}sprite.jpg`, sprite, 'image/jpeg');
  const spriteInfo: SpriteInfo = { intervalMs, count, cols, rows, width: tw, height: th };
  await db.update(videos).set({ posterKey: `${prefix}poster.jpg`, spriteKey: `${prefix}sprite.jpg`, sprite: spriteInfo }).where(eq(videos.id, videoId));

  // 4. Divide the recording into analysis segments (timestamps stay in original-video ms).
  await begin('segments');
  const segMs = config.segmentSeconds * 1000;
  const segs: (typeof videoSegments.$inferInsert)[] = [];
  for (let i = 0, s = 0; s < probe.durationMs; i++, s += segMs) {
    segs.push({ videoId, index: i, startMs: s, endMs: Math.min(probe.durationMs, s + segMs) });
  }
  await db.transaction(async (tx) => {
    await tx.delete(videoSegments).where(eq(videoSegments.videoId, videoId));
    for (let i = 0; i < segs.length; i += 500) await tx.insert(videoSegments).values(segs.slice(i, i + 500));
  });

  // 5. Playback copy, only when browsers cannot play the original.
  if (needProxy) {
    await begin('proxy');
    const out = path.join(work, 'playback.mp4');
    await run(config.ffmpegPath, ['-hide_banner', '-nostats', '-y', '-i', input, '-map', '0:v:0', '-map', '0:a:0?',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
      '-vf', "scale='if(gt(iw,ih),-2,min(720,iw))':'if(gt(iw,ih),min(720,ih),-2)'",
      '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', '-progress', 'pipe:1', out],
    { durationMs: probe.durationMs, onProgress: tick });
    await storage.putFile(`${prefix}playback.mp4`, out, 'video/mp4');
    await db.update(videos).set({ proxyKey: `${prefix}playback.mp4` }).where(eq(videos.id, videoId));
  } else if (video.proxyKey) {
    await db.update(videos).set({ proxyKey: null }).where(eq(videos.id, videoId));
  }

  // 6. Possible quarter breaks (black / frozen picture, with silence as supporting evidence).
  await begin('breaks');
  const minSec = config.breakMinSeconds;
  const detectMin = Math.max(2, Math.min(5, minSec / 2));
  const args = ['-hide_banner', '-nostats', '-skip_frame', 'nokey', '-i', input, '-map', '0:v:0',
    '-vf', `scale=160:-2,blackdetect=d=${detectMin}:pix_th=0.10,freezedetect=n=-50dB:d=${detectMin}`];
  if (probe.audioCodec) args.push('-map', '0:a:0', '-af', `silencedetect=n=-45dB:d=${detectMin}`);
  args.push('-f', 'null', '-progress', 'pipe:1', '-');
  const { stderr } = await run(config.ffmpegPath, args, { durationMs: probe.durationMs, onProgress: tick });
  const breaks = suggestBreaks(parseDetections(stderr, durSec), minSec);

  const now = new Date().toISOString();
  await db.update(videos).set({ breakSuggestions: breaks, status: 'ready', readyAt: now, error: null, updatedAt: now }).where(eq(videos.id, videoId));
  await db.update(videoJobs).set({ status: 'complete', stage: 'complete', progress: 1, etaSeconds: null, error: null, finishedAt: now, updatedAt: now })
    .where(and(eq(videoJobs.id, jobId)));
}
