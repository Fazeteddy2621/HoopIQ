import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../db/client.ts';
import { clipFolders, clipFolderItems, highlightClips, shareLinks, teams, type ShareItem } from '../db/schema.ts';
import { parse, teamParam, uuidParam } from '../lib/validate.ts';
import { requireUser, requireTeam } from '../lib/auth.ts';
import { HttpError, badRequest, notFound } from '../lib/errors.ts';
import { sendStored } from '../video/send.ts';
import { newShareToken, SHARE_EXPIRY_DAYS, MAX_SHARE_ITEMS, MAX_SHARE_MS } from '../video/share.ts';
import { teamClips, publicClip, type HighlightDeps } from './highlights.ts';

const MAX_FOLDER_CLIPS = 200;
const name = z.string().trim().min(1, 'Give the folder a name').max(80);
const folderCreate = z.object({ name, clipIds: z.array(z.uuid()).max(MAX_FOLDER_CLIPS).default([]) });
const folderPatch = z.object({ name });
const clipIdsBody = z.object({ clipIds: z.array(z.uuid()).min(1).max(MAX_FOLDER_CLIPS) });
const orderBody = z.object({ clipIds: z.array(z.uuid()).max(MAX_FOLDER_CLIPS) });
const folderClipParam = z.object({ id: z.uuid(), clipId: z.uuid() });
const shareCreate = z.object({
  kind: z.enum(['clip', 'folder']),
  clipId: z.uuid().optional(),
  folderId: z.uuid().optional(),
  expiresInDays: z.union(SHARE_EXPIRY_DAYS.map((d) => z.literal(d)) as unknown as [z.ZodLiteral<1>, z.ZodLiteral<7>, z.ZodLiteral<30>]).default(7),
});
const tokenParam = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
const shareQuery = z.object({ download: z.enum(['1']).optional() });

const isLive = (s: typeof shareLinks.$inferSelect, now = Date.now()) => !s.revokedAt && Date.parse(s.expiresAt) > now;

export default async function shareRoutes(app: FastifyInstance, { db, storage, queue, config }: HighlightDeps) {
  async function folderWithAccess(userId: string, id: string, min: 'viewer' | 'coach' = 'viewer') {
    const folder = await db.query.clipFolders.findFirst({ where: eq(clipFolders.id, id) });
    if (!folder) throw notFound('Folder not found');
    await requireTeam(db, userId, folder.teamId, min).catch((e) => { if (e instanceof HttpError && e.status === 404) throw notFound('Folder not found'); throw e; });
    return folder;
  }
  /** The team's clips with these ids, or a 400 naming what is wrong. */
  async function teamClipIds(teamId: string, ids: string[]) {
    const uniq = [...new Set(ids)];
    if (!uniq.length) return [];
    const rows = await db.select({ id: highlightClips.id }).from(highlightClips).where(and(eq(highlightClips.teamId, teamId), inArray(highlightClips.id, uniq)));
    if (rows.length !== uniq.length) throw badRequest('A clip is not on this team');
    return uniq;
  }
  async function appendClips(tx: DB, folderId: string, ids: string[]) {
    const existing = await tx.select({ clipId: clipFolderItems.clipId, position: clipFolderItems.position }).from(clipFolderItems).where(eq(clipFolderItems.folderId, folderId));
    const have = new Set(existing.map((e) => e.clipId));
    const add = ids.filter((id) => !have.has(id));
    if (existing.length + add.length > MAX_FOLDER_CLIPS) throw badRequest(`A folder holds at most ${MAX_FOLDER_CLIPS} clips`);
    let pos = existing.reduce((m, e) => Math.max(m, e.position), -1);
    if (add.length) await tx.insert(clipFolderItems).values(add.map((clipId) => ({ folderId, clipId, position: ++pos })));
    await tx.update(clipFolders).set({ updatedAt: new Date().toISOString() }).where(eq(clipFolders.id, folderId));
    return add.length;
  }
  async function folderClips(folderId: string, teamId: string) {
    const items = await db.select().from(clipFolderItems).where(eq(clipFolderItems.folderId, folderId)).orderBy(asc(clipFolderItems.position));
    if (!items.length) return [];
    const rows = await teamClips(db, teamId, inArray(highlightClips.id, items.map((i) => i.clipId)));
    const byId = new Map(rows.map((r) => [r.clip.id, r]));
    return items.flatMap((i) => { const r = byId.get(i.clipId); return r ? [publicClip(r)] : []; });
  }
  /** Drop the rendered file of a link that no longer plays (revoked or expired). */
  async function retire(s: typeof shareLinks.$inferSelect) {
    if (!s.fileKey) return;
    await storage.deletePrefix(s.fileKey);
    await db.update(shareLinks).set({ fileKey: null }).where(eq(shareLinks.id, s.id));
  }
  const publicShare = (s: typeof shareLinks.$inferSelect) => {
    const { fileKey, teamId, ...rest } = s;
    void fileKey; void teamId;
    return { ...rest, active: isLive(s), path: `/s/${s.token}` };
  };

  // ---------- folders ----------
  app.get('/teams/:teamId/folders', async (req) => {
    const user = requireUser(req);
    const { teamId } = parse(teamParam, req.params);
    await requireTeam(db, user.id, teamId);
    const rows = await db.select({
      folder: clipFolders,
      clipCount: sql<number>`(select count(*)::int from ${clipFolderItems} where ${clipFolderItems.folderId} = "clip_folders"."id")`,
      durationMs: sql<number>`(select coalesce(sum(c.end_ms - c.start_ms), 0)::int from ${clipFolderItems} i join highlight_clips c on c.id = i.clip_id where i.folder_id = "clip_folders"."id")`,
    }).from(clipFolders).where(eq(clipFolders.teamId, teamId)).orderBy(asc(sql`lower(${clipFolders.name})`));
    return { folders: rows.map((r) => ({ ...r.folder, clipCount: r.clipCount, durationMs: r.durationMs })) };
  });

  app.post('/teams/:teamId/folders', async (req, reply) => {
    const user = requireUser(req);
    const { teamId } = parse(teamParam, req.params);
    const b = parse(folderCreate, req.body);
    await requireTeam(db, user.id, teamId, 'coach');
    const ids = await teamClipIds(teamId, b.clipIds);
    const folder = await db.transaction(async (tx) => {
      const [f] = await tx.insert(clipFolders).values({ teamId, name: b.name, createdBy: user.id }).returning();
      await appendClips(tx as unknown as DB, f!.id, ids);
      return f!;
    });
    return reply.code(201).send({ folder: { ...folder, clips: await folderClips(folder.id, teamId) } });
  });

  app.get('/folders/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const folder = await folderWithAccess(user.id, id);
    return { folder: { ...folder, clips: await folderClips(id, folder.teamId) } };
  });

  app.patch('/folders/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const b = parse(folderPatch, req.body);
    await folderWithAccess(user.id, id, 'coach');
    const [folder] = await db.update(clipFolders).set({ name: b.name, updatedAt: new Date().toISOString() }).where(eq(clipFolders.id, id)).returning();
    return { folder };
  });

  /** Deleting a folder keeps its clips (they stay on their videos and in other folders). Links made from it keep working until they expire or are revoked. */
  app.delete('/folders/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    await folderWithAccess(user.id, id, 'coach');
    await db.delete(clipFolders).where(eq(clipFolders.id, id));
    return { deleted: true };
  });

  app.post('/folders/:id/clips', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const b = parse(clipIdsBody, req.body);
    const folder = await folderWithAccess(user.id, id, 'coach');
    const ids = await teamClipIds(folder.teamId, b.clipIds);
    const added = await db.transaction((tx) => appendClips(tx as unknown as DB, id, ids));
    return { added, folder: { ...folder, clips: await folderClips(id, folder.teamId) } };
  });

  app.delete('/folders/:id/clips/:clipId', async (req) => {
    const user = requireUser(req);
    const { id, clipId } = parse(folderClipParam, req.params);
    await folderWithAccess(user.id, id, 'coach');
    const gone = await db.delete(clipFolderItems).where(and(eq(clipFolderItems.folderId, id), eq(clipFolderItems.clipId, clipId))).returning();
    if (!gone.length) throw notFound('That clip is not in this folder');
    return { removed: true };
  });

  app.put('/folders/:id/order', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const b = parse(orderBody, req.body);
    const folder = await folderWithAccess(user.id, id, 'coach');
    await db.transaction(async (tx) => {
      const have = await tx.select({ clipId: clipFolderItems.clipId }).from(clipFolderItems).where(eq(clipFolderItems.folderId, id));
      const set = new Set(have.map((h) => h.clipId));
      if (b.clipIds.length !== set.size || new Set(b.clipIds).size !== set.size || !b.clipIds.every((c) => set.has(c))) {
        throw badRequest('The order must list every clip in the folder exactly once. Reload the folder and try again.');
      }
      for (const [i, clipId] of b.clipIds.entries()) {
        await tx.update(clipFolderItems).set({ position: i }).where(and(eq(clipFolderItems.folderId, id), eq(clipFolderItems.clipId, clipId)));
      }
    });
    return { folder: { ...folder, clips: await folderClips(id, folder.teamId) } };
  });

  // ---------- share links ----------
  /** Coaches make links. The link freezes the clip ranges now, and plays only a video rendered from them. */
  app.post('/teams/:teamId/shares', async (req, reply) => {
    const user = requireUser(req);
    const { teamId } = parse(teamParam, req.params);
    const b = parse(shareCreate, req.body);
    await requireTeam(db, user.id, teamId, 'coach');
    let title: string;
    let rows;
    if (b.kind === 'clip') {
      if (!b.clipId) throw badRequest('Choose the clip to share');
      rows = await teamClips(db, teamId, eq(highlightClips.id, b.clipId));
      if (!rows.length) throw badRequest('Clip is not on this team');
      title = rows[0]!.clip.title;
    } else {
      if (!b.folderId) throw badRequest('Choose the folder to share');
      const folder = await db.query.clipFolders.findFirst({ where: and(eq(clipFolders.id, b.folderId), eq(clipFolders.teamId, teamId)) });
      if (!folder) throw badRequest('Folder is not on this team');
      const clips = await folderClips(folder.id, teamId);
      if (!clips.length) throw badRequest('The folder is empty. Add clips before sharing it.');
      rows = clips.map((c) => ({ clip: c }));
      title = folder.name;
    }
    const items: ShareItem[] = rows.map((r) => ({ clipId: r.clip.id, videoId: r.clip.videoId, startMs: r.clip.startMs, endMs: r.clip.endMs, title: r.clip.title }));
    const durationMs = items.reduce((n, i) => n + i.endMs - i.startMs, 0);
    if (items.length > MAX_SHARE_ITEMS || durationMs > MAX_SHARE_MS) {
      throw badRequest(`A shared video can hold at most ${MAX_SHARE_ITEMS} clips and ${MAX_SHARE_MS / 60_000} minutes`);
    }
    const expiresAt = new Date(Date.now() + b.expiresInDays * 86_400_000).toISOString();
    const [share] = await db.insert(shareLinks).values({
      token: newShareToken(), teamId, kind: b.kind, clipId: b.kind === 'clip' ? b.clipId : null, folderId: b.kind === 'folder' ? b.folderId : null,
      title, items, durationMs, createdBy: user.id, expiresAt,
    }).returning();
    try {
      await queue.enqueueShare(share!.id);
    } catch (e) {
      await db.update(shareLinks).set({ status: 'failed', error: 'The video could not be queued for rendering. Try again.' }).where(eq(shareLinks.id, share!.id));
      throw new HttpError(503, `The render queue is unavailable (${(e as Error).message})`, 'queue_unavailable');
    }
    return reply.code(201).send({ share: publicShare(share!) });
  });

  app.get('/teams/:teamId/shares', async (req) => {
    const user = requireUser(req);
    const { teamId } = parse(teamParam, req.params);
    await requireTeam(db, user.id, teamId, 'coach');
    const rows = await db.select().from(shareLinks).where(eq(shareLinks.teamId, teamId)).orderBy(desc(shareLinks.createdAt));
    for (const s of rows) if (!isLive(s) && s.fileKey) await retire(s);
    return { shares: rows.map(publicShare) };
  });

  app.get('/shares/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const s = await db.query.shareLinks.findFirst({ where: eq(shareLinks.id, id) });
    if (!s) throw notFound('Link not found');
    await requireTeam(db, user.id, s.teamId, 'coach').catch((e) => { if (e instanceof HttpError && e.status === 404) throw notFound('Link not found'); throw e; });
    return { share: publicShare(s) };
  });

  /** Revoke: the link stops working at once and its rendered video is deleted. */
  app.delete('/shares/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const s = await db.query.shareLinks.findFirst({ where: eq(shareLinks.id, id) });
    if (!s) throw notFound('Link not found');
    await requireTeam(db, user.id, s.teamId, 'coach').catch((e) => { if (e instanceof HttpError && e.status === 404) throw notFound('Link not found'); throw e; });
    const [revoked] = await db.update(shareLinks).set({ revokedAt: s.revokedAt ?? new Date().toISOString() }).where(eq(shareLinks.id, id)).returning();
    await retire(revoked!);
    return { share: publicShare({ ...revoked!, fileKey: null }) };
  });

  // ---------- public (no sign-in; the token is the permission) ----------
  const rl = { config: { rateLimit: { max: config.publicShareRateLimit, timeWindow: '1 minute' } } };
  async function liveShare(token: string) {
    const s = await db.query.shareLinks.findFirst({ where: and(eq(shareLinks.token, token), isNull(shareLinks.revokedAt)) });
    if (!s) throw notFound('This link does not exist or was turned off');
    if (!isLive(s)) { await retire(s); throw notFound('This link has expired'); }
    return s;
  }

  app.get('/public/shares/:token', rl, async (req, reply) => {
    const { token } = parse(tokenParam, req.params);
    const s = await liveShare(token);
    const team = await db.query.teams.findFirst({ where: eq(teams.id, s.teamId), columns: { name: true } });
    reply.header('Cache-Control', 'no-store').header('X-Robots-Tag', 'noindex, nofollow');
    let at = 0;
    return {
      share: {
        title: s.title, kind: s.kind, teamName: team?.name ?? '', status: s.status, progress: s.progress,
        error: s.status === 'failed' ? 'This video could not be prepared. Ask the coach for a new link.' : null,
        expiresAt: s.expiresAt, durationMs: s.durationMs,
        // Chapters in the rendered video, not positions in the original recordings.
        chapters: s.items.map((i) => { const c = { title: i.title, startMs: at, endMs: at + i.endMs - i.startMs }; at = c.endMs; return c; }),
      },
    };
  });

  app.get('/public/shares/:token/video', rl, async (req, reply) => {
    const { token } = parse(tokenParam, req.params);
    const q = parse(shareQuery, req.query);
    const s = await liveShare(token);
    if (s.status !== 'ready' || !s.fileKey) throw notFound('This video is still being prepared');
    reply.header('X-Robots-Tag', 'noindex, nofollow');
    const left = Math.floor((Date.parse(s.expiresAt) - Date.now()) / 1000);
    const safe = s.title.replace(/[^\w .-]+/g, '').trim().slice(0, 60) || 'clips';
    return sendStored(storage, reply, s.fileKey, 'video/mp4', req.headers.range,
      { download: q.download ? `${safe}.mp4` : undefined, cache: 'private, no-store', signedSeconds: Math.max(60, Math.min(3600, left)) });
  });
}
