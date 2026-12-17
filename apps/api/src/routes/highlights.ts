import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { AppDeps } from '../app.ts';
import type { DB } from '../db/client.ts';
import { highlightClips, highlightReels, reelItems, videos, games, players, teams, REEL_KINDS } from '../db/schema.ts';
import { parse, teamParam, uuidParam } from '../lib/validate.ts';
import { requireUser, requireTeam } from '../lib/auth.ts';
import { HttpError, badRequest, conflict, notFound } from '../lib/errors.ts';
import type { Storage } from '../video/storage.ts';
import type { VideoQueue } from '../video/queue.ts';
import { HIGHLIGHT } from '../ai/clips.ts';
import { MAX_REEL_ITEMS, MAX_REEL_MS } from '../ai/reels.ts';
import { loadVideo } from './videos.ts';

export interface HighlightDeps extends AppDeps { storage: Storage; queue: VideoQueue }

const clipsQuery = z.object({
  playerId: z.uuid().optional(), videoId: z.uuid().optional(), gameId: z.uuid().optional(),
  category: z.enum(['offense', 'defense', 'hustle', 'other']).optional(),
  verified: z.enum(['true', 'false']).optional(),
});
const clipCreate = z.object({
  startMs: z.int().min(0), endMs: z.int().min(1), eventMs: z.int().min(0).optional(),
  title: z.string().trim().min(1).max(120), category: z.enum(['offense', 'defense', 'hustle', 'other']).default('other'),
  playerId: z.uuid().nullable().default(null),
});
const clipPatch = z.object({ title: z.string().trim().min(1).max(120).optional(), category: z.enum(['offense', 'defense', 'hustle', 'other']).optional(), playerId: z.uuid().nullable().optional() });
const reelCreate = z.object({
  kind: z.enum(REEL_KINDS),
  playerId: z.uuid().nullable().default(null),
  gameId: z.uuid().nullable().default(null),
  title: z.string().trim().min(1).max(120).optional(),
  /** Team reels only: also include AI clips nobody has confirmed yet (shown flagged). */
  includeUnverified: z.boolean().default(false),
});
const reelUpdate = z.object({
  version: z.int().min(1),
  title: z.string().trim().min(1).max(120).optional(),
  items: z.array(z.object({ clipId: z.uuid(), startMs: z.int().min(0), endMs: z.int().min(1) })).max(MAX_REEL_ITEMS).optional(),
});
const confirmBody = z.object({ confirm: z.literal(true) });

const KIND_TITLE: Record<(typeof REEL_KINDS)[number], string> = {
  best: 'Best plays', offense: 'Offense', defense: 'Defense', hustle: 'Hustle plays', complete_game: 'Complete game',
  last5: 'Last 5 games', last10: 'Last 10 games', season: 'Season', custom: 'Custom reel',
};

export type ClipRow = { clip: typeof highlightClips.$inferSelect; videoTitle: string; gameDate: string | null; opponent: string | null; seasonId: string | null };

export async function teamClips(db: DB, teamId: string, where?: ReturnType<typeof and>) {
  const rows = await db.select({
    clip: highlightClips, videoTitle: videos.title, gameDate: games.scheduledAt, opponent: games.opponent, seasonId: games.seasonId,
  }).from(highlightClips)
    .innerJoin(videos, eq(videos.id, highlightClips.videoId))
    .leftJoin(games, eq(games.id, highlightClips.gameId))
    .where(and(eq(highlightClips.teamId, teamId), where))
    .orderBy(asc(games.scheduledAt), asc(highlightClips.videoId), asc(highlightClips.eventMs));
  return rows as ClipRow[];
}

export const publicClip = (r: ClipRow) => ({ ...r.clip, videoTitle: r.videoTitle, gameDate: r.gameDate, opponent: r.opponent });

/** Pick the clips for a generated reel (pure: given the team's clips, in chronological order). */
export function pickClips(
  kind: (typeof REEL_KINDS)[number], rows: ClipRow[], opts: { playerId: string | null; gameId: string | null; includeUnverified: boolean; seasonId: string | null },
) {
  let pool = rows.filter((r) => (opts.playerId ? r.clip.verified && r.clip.playerId === opts.playerId : r.clip.verified || opts.includeUnverified));
  const gamesDesc = () => [...new Set([...pool].reverse().map((r) => r.clip.gameId).filter((g): g is string => !!g))];
  switch (kind) {
    case 'custom': pool = []; break;
    case 'offense': case 'defense': case 'hustle': pool = pool.filter((r) => r.clip.category === kind); break;
    case 'complete_game': pool = pool.filter((r) => r.clip.gameId === opts.gameId); break;
    case 'last5': case 'last10': {
      const keep = new Set(gamesDesc().slice(0, kind === 'last5' ? 5 : 10));
      pool = pool.filter((r) => r.clip.gameId && keep.has(r.clip.gameId));
      break;
    }
    case 'season': pool = pool.filter((r) => r.seasonId && r.seasonId === opts.seasonId); break;
    case 'best': {
      const score = (r: ClipRow) => (r.clip.eventType ? HIGHLIGHT[r.clip.eventType]?.score ?? 0 : 1) + (r.clip.verified ? 0.5 : 0);
      pool = [...pool].sort((a, b) => score(b) - score(a)).slice(0, 15);
      break;
    }
  }
  const out: ClipRow[] = [];
  let total = 0;
  for (const r of pool) {
    const len = r.clip.endMs - r.clip.startMs;
    if (out.length >= MAX_REEL_ITEMS || total + len > MAX_REEL_MS) break;
    out.push(r);
    total += len;
  }
  return { picked: out, omitted: pool.length - out.length };
}

export default async function highlightRoutes(app: FastifyInstance, { db, storage, queue }: HighlightDeps) {
  async function clipWithAccess(userId: string, id: string, min: 'viewer' | 'coach' = 'viewer') {
    const clip = await db.query.highlightClips.findFirst({ where: eq(highlightClips.id, id) });
    if (!clip) throw notFound('Clip not found');
    await requireTeam(db, userId, clip.teamId, min).catch((e) => { if (e instanceof HttpError && e.status === 404) throw notFound('Clip not found'); throw e; });
    return clip;
  }
  async function reelWithAccess(userId: string, id: string, min: 'viewer' | 'coach' = 'viewer') {
    const reel = await db.query.highlightReels.findFirst({ where: eq(highlightReels.id, id) });
    if (!reel) throw notFound('Reel not found');
    await requireTeam(db, userId, reel.teamId, min).catch((e) => { if (e instanceof HttpError && e.status === 404) throw notFound('Reel not found'); throw e; });
    return reel;
  }
  async function checkPlayer(teamId: string, playerId: string | null | undefined) {
    if (!playerId) return;
    const p = await db.query.players.findFirst({ where: and(eq(players.id, playerId), eq(players.teamId, teamId)) });
    if (!p) throw badRequest('Player is not on this team');
  }

  app.get('/teams/:teamId/clips', async (req) => {
    const user = requireUser(req);
    const { teamId } = parse(teamParam, req.params);
    const q = parse(clipsQuery, req.query);
    await requireTeam(db, user.id, teamId);
    const rows = await teamClips(db, teamId, and(
      q.playerId ? eq(highlightClips.playerId, q.playerId) : undefined, q.videoId ? eq(highlightClips.videoId, q.videoId) : undefined,
      q.gameId ? eq(highlightClips.gameId, q.gameId) : undefined, q.category ? eq(highlightClips.category, q.category) : undefined,
      q.verified ? eq(highlightClips.verified, q.verified === 'true') : undefined,
    ));
    return { clips: rows.map(publicClip) };
  });

  /** A clip a coach marks by hand is verified by definition (a person chose it). */
  app.post('/videos/:id/clips', async (req, reply) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const b = parse(clipCreate, req.body);
    const { video } = await loadVideo(db, user.id, id, 'coach');
    if (b.endMs <= b.startMs) throw badRequest('The clip must end after it starts');
    if (video.durationMs && b.endMs > video.durationMs) throw badRequest('The clip ends after the video does');
    if (b.endMs - b.startMs > 120_000) throw badRequest('A clip can be at most 2 minutes');
    await checkPlayer(video.teamId, b.playerId);
    const [clip] = await db.insert(highlightClips).values({
      teamId: video.teamId, videoId: id, gameId: video.gameId, playerId: b.playerId, category: b.category, title: b.title,
      startMs: b.startMs, endMs: b.endMs, eventMs: b.eventMs ?? b.startMs, verified: true, createdBy: user.id,
    }).returning();
    return reply.code(201).send({ clip });
  });

  app.patch('/clips/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const b = parse(clipPatch, req.body);
    const clip = await clipWithAccess(user.id, id, 'coach');
    if (b.playerId !== undefined && clip.aiEventId) throw conflict('This clip follows its AI event: change the player by reviewing the event');
    await checkPlayer(clip.teamId, b.playerId);
    const [updated] = await db.update(highlightClips).set(b).where(eq(highlightClips.id, id)).returning();
    return { clip: updated };
  });

  app.delete('/clips/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const clip = await clipWithAccess(user.id, id, 'coach');
    if (clip.aiEventId) throw conflict('This clip follows its AI event: reject the event to remove it');
    await db.transaction(async (tx) => {
      // Reels that used this clip change: bump their version so an earlier export is shown as out of date.
      const used = await tx.selectDistinct({ reelId: reelItems.reelId }).from(reelItems).where(eq(reelItems.clipId, id));
      if (used.length) {
        await tx.update(highlightReels).set({ version: sql`${highlightReels.version} + 1`, updatedAt: new Date().toISOString() })
          .where(inArray(highlightReels.id, used.map((u) => u.reelId)));
      }
      await tx.delete(highlightClips).where(eq(highlightClips.id, id));
    });
    return { deleted: true };
  });

  app.get('/teams/:teamId/reels', async (req) => {
    const user = requireUser(req);
    const { teamId } = parse(teamParam, req.params);
    await requireTeam(db, user.id, teamId);
    const reels = await db.select().from(highlightReels).where(eq(highlightReels.teamId, teamId)).orderBy(desc(highlightReels.updatedAt));
    const counts = reels.length
      ? await db.select({ reelId: reelItems.reelId, startMs: reelItems.startMs, endMs: reelItems.endMs }).from(reelItems).where(inArray(reelItems.reelId, reels.map((r) => r.id)))
      : [];
    return {
      reels: reels.map((r) => {
        const its = counts.filter((c) => c.reelId === r.id);
        return { ...publicReel(r), clipCount: its.length, durationMs: its.reduce((n, c) => n + c.endMs - c.startMs, 0) };
      }),
    };
  });

  app.post('/teams/:teamId/reels', async (req, reply) => {
    const user = requireUser(req);
    const { teamId } = parse(teamParam, req.params);
    const b = parse(reelCreate, req.body);
    await requireTeam(db, user.id, teamId, 'coach');
    await checkPlayer(teamId, b.playerId);
    if (b.playerId && b.includeUnverified) throw badRequest('A player reel only uses verified clips');
    if (b.kind === 'complete_game') {
      if (!b.gameId) throw badRequest('Choose the game for a complete-game reel');
      const g = await db.query.games.findFirst({ where: and(eq(games.id, b.gameId), eq(games.teamId, teamId)) });
      if (!g) throw badRequest('Game is not on this team');
    }
    const team = (await db.query.teams.findFirst({ where: eq(teams.id, teamId) }))!;
    const rows = await teamClips(db, teamId);
    const { picked, omitted } = pickClips(b.kind, rows, { ...b, seasonId: team.currentSeasonId });
    const player = b.playerId ? await db.query.players.findFirst({ where: eq(players.id, b.playerId) }) : null;
    const title = b.title ?? `${KIND_TITLE[b.kind]} — ${player ? `${player.firstName} ${player.lastName}` : team.name}`;
    const reel = await db.transaction(async (tx) => {
      const [r] = await tx.insert(highlightReels).values({ teamId, playerId: b.playerId, gameId: b.gameId, kind: b.kind, title, createdBy: user.id }).returning();
      if (picked.length) {
        await tx.insert(reelItems).values(picked.map((p, i) => ({ reelId: r!.id, position: i, clipId: p.clip.id, startMs: p.clip.startMs, endMs: p.clip.endMs })));
      }
      return r!;
    });
    return reply.code(201).send({ reel: await reelDetail(reel.id), omitted });
  });

  function publicReel(r: typeof highlightReels.$inferSelect) {
    const { exportKey, ...rest } = r;
    return { ...rest, hasExport: !!exportKey, exportStale: !!exportKey && r.exportedVersion !== r.version };
  }

  async function reelDetail(id: string) {
    const reel = (await db.query.highlightReels.findFirst({ where: eq(highlightReels.id, id) }))!;
    const items = await db.select({ item: reelItems, clip: highlightClips, videoTitle: videos.title, durationMs: videos.durationMs })
      .from(reelItems).innerJoin(highlightClips, eq(highlightClips.id, reelItems.clipId)).innerJoin(videos, eq(videos.id, highlightClips.videoId))
      .where(eq(reelItems.reelId, id)).orderBy(asc(reelItems.position));
    return {
      ...publicReel(reel),
      items: items.map((x) => ({ ...x.item, clip: x.clip, videoTitle: x.videoTitle, videoDurationMs: x.durationMs })),
      durationMs: items.reduce((n, x) => n + x.item.endMs - x.item.startMs, 0),
    };
  }

  app.get('/reels/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    await reelWithAccess(user.id, id);
    return { reel: await reelDetail(id) };
  });

  /** Save the reel: rename, add, remove, reorder and trim in one versioned write. */
  app.put('/reels/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const b = parse(reelUpdate, req.body);
    const reel = await reelWithAccess(user.id, id, 'coach');
    if (reel.version !== b.version) throw conflict('This reel was changed elsewhere. Reload it to see the latest version.');
    if (b.items) {
      const ids = [...new Set(b.items.map((i) => i.clipId))];
      const clips = ids.length ? await db.select({ clip: highlightClips, durationMs: videos.durationMs }).from(highlightClips)
        .innerJoin(videos, eq(videos.id, highlightClips.videoId)).where(inArray(highlightClips.id, ids)) : [];
      let total = 0;
      for (const it of b.items) {
        const c = clips.find((x) => x.clip.id === it.clipId);
        if (!c || c.clip.teamId !== reel.teamId) throw badRequest('A clip in the reel is not on this team');
        if (reel.playerId && (!c.clip.verified || c.clip.playerId !== reel.playerId)) {
          throw badRequest(`"${c.clip.title}" is not a verified clip of this player, so it cannot go in their reel`);
        }
        if (it.endMs <= it.startMs) throw badRequest('Each clip must end after it starts');
        if (c.durationMs && it.endMs > c.durationMs) throw badRequest(`"${c.clip.title}" is trimmed past the end of its video`);
        if (it.endMs - it.startMs > 120_000) throw badRequest('A clip can be at most 2 minutes');
        total += it.endMs - it.startMs;
      }
      if (total > MAX_REEL_MS) throw badRequest(`A reel can be at most ${MAX_REEL_MS / 60000} minutes`);
    }
    await db.transaction(async (tx) => {
      await tx.update(highlightReels).set({ title: b.title ?? reel.title, version: reel.version + 1, updatedAt: new Date().toISOString() }).where(eq(highlightReels.id, id));
      if (b.items) {
        await tx.delete(reelItems).where(eq(reelItems.reelId, id));
        if (b.items.length) await tx.insert(reelItems).values(b.items.map((it, i) => ({ reelId: id, position: i, ...it })));
      }
    });
    return { reel: await reelDetail(id) };
  });

  app.delete('/reels/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    parse(confirmBody, req.body);
    const reel = await reelWithAccess(user.id, id, 'coach');
    await db.delete(highlightReels).where(eq(highlightReels.id, id));
    await storage.deletePrefix(`teams/${reel.teamId}/reels/${reel.id}/`);
    return { deleted: true };
  });

  app.post('/reels/:id/export', async (req, reply) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const reel = await reelWithAccess(user.id, id, 'coach');
    const first = await db.select({ p: reelItems.position }).from(reelItems).where(eq(reelItems.reelId, id)).limit(1);
    if (!first.length) throw badRequest('Add at least one clip before exporting');
    if (reel.exportStatus === 'ready' && reel.exportedVersion === reel.version) return reply.code(200).send({ reel: await reelDetail(id) });
    await db.update(highlightReels).set({ exportStatus: 'queued', exportProgress: 0, exportError: null, updatedAt: new Date().toISOString() }).where(eq(highlightReels.id, id));
    let queueWarning: string | null = null;
    try { await queue.enqueueExport(id, reel.version); } catch (e) {
      app.log.error({ err: e }, 'could not reach the job queue');
      queueWarning = 'The export is saved, but the background worker cannot be reached right now. It will start when the worker is available.';
    }
    return reply.code(202).send({ reel: await reelDetail(id), queueWarning });
  });

  app.get('/reels/:id/download', async (req, reply) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const reel = await reelWithAccess(user.id, id);
    if (!reel.exportKey || reel.exportStatus !== 'ready') throw conflict('This reel has not been exported yet');
    const name = `${reel.title.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'reel'}.mp4`;
    if (storage.driver === 's3') return reply.redirect((await storage.signedUrl(reel.exportKey, 600, 'video/mp4'))!);
    const size = await storage.size(reel.exportKey);
    if (size === null) throw notFound('Export file is missing. Export the reel again.');
    reply.header('Content-Type', 'video/mp4').header('Content-Length', size)
      .header('Content-Disposition', `attachment; filename="${name}"`).header('Cache-Control', 'private, no-store');
    return reply.send(await storage.readStream(reel.exportKey));
  });
}
