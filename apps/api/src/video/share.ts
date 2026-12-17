import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { shareLinks, videos } from '../db/schema.ts';
import { renderClips, type ExportDeps } from '../ai/reels.ts';
import { ToolError } from './ffmpeg.ts';

export const shareKey = (teamId: string, shareId: string) => `teams/${teamId}/shares/${shareId}/clips.mp4`;
/** 32 random bytes, URL-safe: unguessable, so the link itself is the permission. */
export const newShareToken = () => randomBytes(32).toString('base64url');
export const SHARE_EXPIRY_DAYS = [1, 7, 30] as const;
export const MAX_SHARE_ITEMS = 60;
export const MAX_SHARE_MS = 20 * 60_000;

/** Render the snapshotted ranges of a share link into its own MP4. */
export async function renderShare(deps: ExportDeps, shareId: string, attempt: number, maxAttempts: number) {
  const { db, storage } = deps;
  const share = await db.query.shareLinks.findFirst({ where: eq(shareLinks.id, shareId) });
  if (!share || share.revokedAt || share.status === 'ready') return;
  const set = (patch: Partial<typeof shareLinks.$inferInsert>) => db.update(shareLinks).set(patch).where(eq(shareLinks.id, shareId));
  await set({ status: 'rendering', progress: 0, error: null });
  const work = await mkdtemp(path.join(os.tmpdir(), 'hoopiq-share-'));
  try {
    const ids = [...new Set(share.items.map((i) => i.videoId))];
    const vids = ids.length ? await db.select().from(videos).where(inArray(videos.id, ids)) : [];
    const byId = new Map(vids.map((v) => [v.id, v]));
    const items = share.items.map((i) => {
      const video = byId.get(i.videoId);
      if (!video) throw new Error(`The video for "${i.title}" was deleted`);
      return { video, startMs: i.startMs, endMs: i.endMs };
    });
    const out = path.join(work, 'share.mp4');
    await renderClips(deps, items, work, out, (p) => set({ progress: p }));
    const key = shareKey(share.teamId, share.id);
    await storage.putFile(key, out, 'video/mp4');
    const latest = await db.query.shareLinks.findFirst({ where: eq(shareLinks.id, shareId) });
    if (!latest || latest.revokedAt) { await storage.deletePrefix(key); return; } // revoked while rendering
    await set({ status: 'ready', progress: 1, fileKey: key });
  } catch (e) {
    const msg = e instanceof ToolError ? `${e.message}: ${e.stderr.trim().split('\n').pop()?.slice(0, 300) ?? ''}` : (e as Error).message;
    const final = attempt >= maxAttempts || /was deleted/.test(msg);
    await set({ status: final ? 'failed' : 'queued', error: final ? msg : `Attempt ${attempt} failed (${msg}). Retrying.` });
    if (final) return;
    throw e;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
