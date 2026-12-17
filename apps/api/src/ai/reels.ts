import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { asc, eq } from 'drizzle-orm';
import type { AppConfig } from '../app.ts';
import type { DB } from '../db/client.ts';
import { highlightReels, reelItems, highlightClips, videos } from '../db/schema.ts';
import type { Storage } from '../video/storage.ts';
import { run, ToolError } from '../video/ffmpeg.ts';

export interface ExportDeps { db: DB; config: AppConfig; storage: Storage }

/** Limits that keep an export a reasonable render job. */
export const MAX_REEL_ITEMS = 60;
export const MAX_REEL_MS = 20 * 60_000;

export const reelKey = (teamId: string, reelId: string, version: number) => `teams/${teamId}/reels/${reelId}/v${version}.mp4`;

/**
 * Render a reel to one MP4: every clip is cut from the stored original (or its playback copy),
 * normalised to 1280x720 / 30 fps / H.264 + AAC so they join cleanly, then concatenated.
 */
export async function exportReel(deps: ExportDeps, reelId: string, version: number, attempt: number, maxAttempts: number) {
  const { db, config, storage } = deps;
  const reel = await db.query.highlightReels.findFirst({ where: eq(highlightReels.id, reelId) });
  if (!reel || reel.version !== version) return; // edited since: a newer export job owns it
  const now = () => new Date().toISOString();
  const set = (patch: Partial<typeof highlightReels.$inferInsert>) =>
    db.update(highlightReels).set({ ...patch, updatedAt: now() }).where(eq(highlightReels.id, reelId));
  await set({ exportStatus: 'rendering', exportProgress: 0, exportError: null });
  const items = await db.select({ item: reelItems, clip: highlightClips, video: videos }).from(reelItems)
    .innerJoin(highlightClips, eq(highlightClips.id, reelItems.clipId))
    .innerJoin(videos, eq(videos.id, highlightClips.videoId))
    .where(eq(reelItems.reelId, reelId)).orderBy(asc(reelItems.position));
  if (!items.length) { await set({ exportStatus: 'failed', exportError: 'The reel has no clips.' }); return; }
  const work = await mkdtemp(path.join(os.tmpdir(), 'hoopiq-reel-'));
  try {
    const final = path.join(work, 'reel.mp4');
    await renderClips(deps, items.map(({ item, video }) => ({ video, startMs: item.startMs, endMs: item.endMs })), work, final,
      (p) => set({ exportProgress: p }));
    const key = reelKey(reel.teamId, reel.id, version);
    await storage.putFile(key, final, 'video/mp4');
    const latest = await db.query.highlightReels.findFirst({ where: eq(highlightReels.id, reelId) });
    if (!latest) { await storage.deletePrefix(key); return; }
    if (latest.exportKey && latest.exportKey !== key) await storage.deletePrefix(latest.exportKey);
    await set({ exportStatus: 'ready', exportProgress: 1, exportKey: key, exportedVersion: version });
  } catch (e) {
    const msg = e instanceof ToolError ? `${e.message}: ${e.stderr.trim().split('\n').pop()?.slice(0, 300) ?? ''}` : (e as Error).message;
    const final = attempt >= maxAttempts;
    await set({ exportStatus: final ? 'failed' : 'queued', exportError: final ? msg : `Attempt ${attempt} failed (${msg}). Retrying.` });
    throw e;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export interface RenderItem { video: typeof videos.$inferSelect; startMs: number; endMs: number }

/**
 * Cut each range from its stored video (playback copy if there is one), normalise to 1280x720 / 30 fps /
 * H.264 + AAC so they join cleanly, and concatenate into `out` (fast-start MP4). Only these ranges are ever
 * in the output. `work` is a scratch folder the caller removes.
 */
export async function renderClips(deps: ExportDeps, items: RenderItem[], work: string, out: string, progress: (p: number) => unknown) {
  const { config, storage } = deps;
  const parts: string[] = [];
  for (const [i, { video, startMs, endMs }] of items.entries()) {
    const key = video.proxyKey ?? video.storageKey;
    if (!key) throw new Error(`Video "${video.title}" is not available`);
    const input = await storage.readerInput(key);
    const part = path.join(work, `p${String(i).padStart(3, '0')}.mp4`);
    const dur = (endMs - startMs) / 1000;
    const silent = !video.audioCodec;
    await run(config.ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-ss', (startMs / 1000).toFixed(3), '-t', dur.toFixed(3), '-i', input,
      ...(silent ? ['-f', 'lavfi', '-t', dur.toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo'] : []),
      '-map', '0:v:0', '-map', silent ? '1:a:0' : '0:a:0',
      '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,fps=30,format=yuv420p',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-shortest', part,
    ]);
    parts.push(part);
    await progress((i + 1) / (items.length + 1));
  }
  const list = path.join(work, 'list.txt');
  await writeFile(list, parts.map((p) => `file '${p}'`).join('\n'));
  await run(config.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', out]);
}
