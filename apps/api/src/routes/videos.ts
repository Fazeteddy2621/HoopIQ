import type { FastifyInstance, FastifyReply } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { AppDeps } from '../app.ts';
import type { DB } from '../db/client.ts';
import { videos, videoJobs, videoUploadParts, videoPeriods, videoSegments, games, gameEvents, notes } from '../db/schema.ts';
import { parse, teamParam, uuidParam } from '../lib/validate.ts';
import { requireUser, requireTeam, type Role } from '../lib/auth.ts';
import { HttpError, badRequest, conflict, notFound } from '../lib/errors.ts';
import { stagingDir, type Storage } from '../video/storage.ts';
import { videoPrefix } from '../video/process.ts';
import type { VideoQueue } from '../video/queue.ts';

const EXT = /\.(mp4|m4v|mov)$/i;
const TYPES = ['video/mp4', 'video/quicktime', 'video/x-m4v', ''];

const createBody = z.object({
  filename: z.string().trim().min(1).max(255).regex(EXT, 'Only MP4 and MOV recordings are supported'),
  size: z.int().min(1),
  contentType: z.string().max(100).default(''),
  lastModified: z.int().min(0).nullable().default(null),
  title: z.string().trim().min(1).max(200).optional(),
  gameId: z.uuid().nullable().default(null),
  /** The uploader confirms they have permission to store this footage (it may show minors). */
  consent: z.literal(true, { error: 'Confirm you have permission to upload this recording' }),
});

const patchBody = z.object({
  version: z.int().min(1),
  title: z.string().trim().min(1).max(200).optional(),
  gameId: z.uuid().nullable().optional(),
  videoStartAt: z.iso.datetime({ offset: true }).nullable().optional(),
});

const periodsBody = z.object({
  periods: z.array(z.object({
    period: z.int().min(1).max(20),
    startMs: z.int().min(0),
    endMs: z.int().min(1).nullable(),
  })).max(20),
});

const partParams = z.object({ id: z.uuid(), n: z.coerce.number().int().min(1) });

export interface VideoDeps extends AppDeps { storage: Storage; queue: VideoQueue }

export async function loadVideo(db: DB, userId: string, id: string, min: Role = 'viewer') {
  const video = await db.query.videos.findFirst({ where: eq(videos.id, id) });
  if (!video) throw notFound('Video not found');
  const role = await requireTeam(db, userId, video.teamId, min).catch((e) => {
    // Hide videos of teams the user cannot see.
    if (e instanceof HttpError && e.status === 404) throw notFound('Video not found');
    throw e;
  });
  return { video, role };
}

async function checkGame(db: DB, teamId: string, gameId: string | null | undefined) {
  if (!gameId) return;
  const g = await db.query.games.findFirst({ where: and(eq(games.id, gameId), eq(games.teamId, teamId)) });
  if (!g) throw badRequest('Game is not on this team');
}

async function usedBytes(db: DB, teamId: string) {
  const [r] = await db.select({ n: sql<string>`coalesce(sum(${videos.sizeBytes}), 0)` }).from(videos).where(eq(videos.teamId, teamId));
  return Number(r?.n ?? 0);
}

async function latestJobs(db: DB, ids: string[]) {
  if (!ids.length) return new Map<string, typeof videoJobs.$inferSelect>();
  const rows = await db.select().from(videoJobs).where(inArray(videoJobs.videoId, ids)).orderBy(desc(videoJobs.queuedAt));
  const m = new Map<string, typeof videoJobs.$inferSelect>();
  for (const r of rows) if (!m.has(r.videoId)) m.set(r.videoId, r);
  return m;
}

/**
 * Resume state. `firstPartSha256` lets a client check that a re-selected file really is the one
 * being uploaded (same name and size is not proof) before it sends the remaining parts.
 */
async function uploadInfo(db: DB, v: typeof videos.$inferSelect) {
  const rows = await db.select({ n: videoUploadParts.partNumber, sha: videoUploadParts.sha256 }).from(videoUploadParts)
    .where(eq(videoUploadParts.videoId, v.id)).orderBy(asc(videoUploadParts.partNumber));
  return {
    partSize: v.partSize, partCount: v.partCount, uploadedParts: rows.map((r) => r.n),
    firstPartSha256: rows.find((r) => r.n === 1)?.sha ?? null,
  };
}

/** Strip storage keys from API output: clients only ever use the authorized endpoints. */
function publicVideo(v: typeof videos.$inferSelect) {
  const { storageKey, posterKey, spriteKey, proxyKey, ...rest } = v;
  return { ...rest, hasPoster: !!posterKey, hasSprite: !!spriteKey, hasPlaybackCopy: !!proxyKey, stored: !!storageKey };
}

const expectedPartSize = (v: typeof videos.$inferSelect, n: number) =>
  n < v.partCount ? v.partSize : v.sizeBytes - v.partSize * (v.partCount - 1);

function parseRange(header: string | undefined, size: number) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return 'invalid' as const;
  let start: number;
  let end: number;
  if (m[1] === '') {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start > end || start >= size) return 'invalid' as const;
  return { start, end };
}

export default async function videoRoutes(app: FastifyInstance, { db, config, storage, queue }: VideoDeps) {
  // Upload parts arrive as raw bytes and are streamed straight to disk (never buffered in memory).
  app.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));

  async function enqueueJob(videoId: string) {
    const [job] = await db.insert(videoJobs).values({ videoId }).returning();
    await db.update(videos).set({ status: 'queued', error: null, updatedAt: new Date().toISOString() }).where(eq(videos.id, videoId));
    try {
      await queue.enqueue({ jobId: job!.id, videoId });
    } catch (e) {
      // The job is saved; the worker re-delivers saved jobs when it (re)starts.
      app.log.error({ err: e }, 'could not reach the job queue');
      return { job: job!, queueWarning: 'Processing is queued but the background worker cannot be reached right now. It will start when the worker is available.' };
    }
    return { job: job!, queueWarning: null };
  }

  app.get('/teams/:teamId/storage', async (req) => {
    const user = requireUser(req);
    const { teamId } = parse(teamParam, req.params);
    await requireTeam(db, user.id, teamId);
    return {
      usedBytes: await usedBytes(db, teamId), quotaBytes: config.teamStorageQuotaBytes,
      maxVideoBytes: config.maxVideoBytes, partSize: config.uploadPartBytes, driver: storage.driver,
    };
  });

  app.get('/teams/:teamId/videos', async (req) => {
    const user = requireUser(req);
    const { teamId } = parse(teamParam, req.params);
    await requireTeam(db, user.id, teamId);
    const rows = await db.select({ video: videos, game: { opponent: games.opponent, scheduledAt: games.scheduledAt } })
      .from(videos).leftJoin(games, eq(games.id, videos.gameId))
      .where(eq(videos.teamId, teamId)).orderBy(desc(videos.createdAt));
    const jobs = await latestJobs(db, rows.map((r) => r.video.id));
    return {
      videos: rows.map((r) => ({ ...publicVideo(r.video), game: r.video.gameId ? r.game : null, job: jobs.get(r.video.id) ?? null })),
    };
  });

  /**
   * Start an upload, or resume one: the same team + file name + size + modified time returns the
   * existing unfinished upload with the parts already received, so re-selecting the file continues.
   */
  app.post('/teams/:teamId/videos', async (req, reply) => {
    const user = requireUser(req);
    const { teamId } = parse(teamParam, req.params);
    const b = parse(createBody, req.body);
    await requireTeam(db, user.id, teamId, 'coach');
    if (!TYPES.includes(b.contentType)) throw badRequest('Only MP4 and MOV recordings are supported');
    if (b.lastModified !== null) {
      const existing = await db.query.videos.findFirst({
        where: and(eq(videos.teamId, teamId), eq(videos.status, 'uploading'), eq(videos.originalFilename, b.filename),
          eq(videos.sizeBytes, b.size), eq(videos.fileLastModified, b.lastModified)),
      });
      if (existing) {
        return reply.code(200).send({ video: publicVideo(existing), upload: await uploadInfo(db, existing), resumed: true });
      }
    }
    if (b.size > config.maxVideoBytes) {
      throw new HttpError(413, `This file is larger than the ${(config.maxVideoBytes / 1024 ** 3).toFixed(1)} GB upload limit`, 'too_large');
    }
    const used = await usedBytes(db, teamId);
    if (used + b.size > config.teamStorageQuotaBytes) {
      throw new HttpError(413, 'Not enough team storage left for this recording. Delete old videos or raise the storage limit.', 'quota_exceeded', { usedBytes: used, quotaBytes: config.teamStorageQuotaBytes });
    }
    await checkGame(db, teamId, b.gameId);
    const partSize = config.uploadPartBytes;
    const partCount = Math.ceil(b.size / partSize);
    if (partCount > 10_000) throw badRequest('File needs too many upload parts; raise UPLOAD_PART_BYTES');
    const contentType = b.contentType || (/\.mov$/i.test(b.filename) ? 'video/quicktime' : 'video/mp4');
    const [video] = await db.insert(videos).values({
      teamId, gameId: b.gameId, title: b.title ?? b.filename.replace(EXT, ''), originalFilename: b.filename,
      contentType, sizeBytes: b.size, fileLastModified: b.lastModified, partSize, partCount,
      uploadedBy: user.id, consentAt: new Date().toISOString(),
    }).returning();
    return reply.code(201).send({ video: publicVideo(video!), upload: { partSize, partCount, uploadedParts: [], firstPartSha256: null }, resumed: false });
  });

  app.get('/videos/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const { video, role } = await loadVideo(db, user.id, id);
    const jobs = await latestJobs(db, [id]);
    const periods = await db.select().from(videoPeriods).where(eq(videoPeriods.videoId, id)).orderBy(asc(videoPeriods.period));
    const [seg] = await db.select({ n: sql<number>`count(*)::int` }).from(videoSegments).where(eq(videoSegments.videoId, id));
    const game = video.gameId ? await db.query.games.findFirst({ where: eq(games.id, video.gameId) }) : null;
    return {
      video: publicVideo(video), role, job: jobs.get(id) ?? null, periods, segmentCount: seg?.n ?? 0,
      game: game ? { id: game.id, opponent: game.opponent, scheduledAt: game.scheduledAt, status: game.status, startedAt: game.startedAt } : null,
      upload: video.status === 'uploading' ? await uploadInfo(db, video) : null,
    };
  });

  app.put('/videos/:id/parts/:n', { bodyLimit: config.uploadPartBytes + 1024 }, async (req) => {
    const user = requireUser(req);
    const { id, n } = parse(partParams, req.params);
    const { video } = await loadVideo(db, user.id, id, 'coach');
    if (video.status !== 'uploading') throw conflict('This upload is already complete');
    if (n > video.partCount) throw badRequest(`Part ${n} is out of range (1–${video.partCount})`);
    const claimed = String(req.headers['x-part-sha256'] ?? '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(claimed)) throw badRequest('Missing or invalid X-Part-SHA256 header');
    const body = req.body as Readable | undefined;
    if (!body || typeof (body as Readable).pipe !== 'function') throw badRequest('Send the part as application/octet-stream');
    const expected = expectedPartSize(video, n);
    const dir = stagingDir(config, id);
    await mkdir(dir, { recursive: true });
    const tmp = path.join(dir, `${n}.${randomUUID()}.tmp`);
    const hash = createHash('sha256');
    let size = 0;
    let head = Buffer.alloc(0);
    const meter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        size += chunk.length;
        if (size > expected) return cb(new HttpError(400, `Part ${n} is larger than expected (${expected} bytes)`, 'bad_part'));
        if (n === 1 && head.length < 12) head = Buffer.concat([head, chunk.subarray(0, 12 - head.length)]);
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    try {
      await pipeline(body, meter, createWriteStream(tmp));
      if (size !== expected) throw new HttpError(400, `Part ${n} has ${size} bytes; expected ${expected}`, 'bad_part');
      const digest = hash.digest('hex');
      if (digest !== claimed) throw new HttpError(400, `Part ${n} was damaged in transit (checksum mismatch); it will be re-sent`, 'checksum_mismatch');
      // MP4 and MOV files are ISO media files: bytes 4–8 are the 'ftyp' box (or a QuickTime atom).
      if (n === 1 && !/^(ftyp|moov|mdat|wide|free|skip)$/.test(head.subarray(4, 8).toString('latin1'))) {
        throw new HttpError(415, 'This file is not an MP4 or MOV video', 'unsupported_media');
      }
      await rename(tmp, path.join(dir, `${n}.part`));
      await db.insert(videoUploadParts).values({ videoId: id, partNumber: n, size, sha256: digest })
        .onConflictDoUpdate({ target: [videoUploadParts.videoId, videoUploadParts.partNumber], set: { size, sha256: digest, receivedAt: new Date().toISOString() } });
    } finally {
      await rm(tmp, { force: true });
    }
    return { part: n, size };
  });

  app.post('/videos/:id/complete', async (req, reply) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const { video } = await loadVideo(db, user.id, id, 'coach');
    if (video.status !== 'uploading') throw conflict('This upload is already complete');
    const parts = await db.select().from(videoUploadParts).where(eq(videoUploadParts.videoId, id));
    const missing = [];
    const have = new Map(parts.map((p) => [p.partNumber, p.size]));
    for (let n = 1; n <= video.partCount; n++) if (have.get(n) !== expectedPartSize(video, n)) missing.push(n);
    if (missing.length) throw new HttpError(409, `Upload is missing ${missing.length} part(s)`, 'incomplete', { missing: missing.slice(0, 100) });
    const { job, queueWarning } = await enqueueJob(id);
    return reply.code(202).send({ job, queueWarning });
  });

  app.post('/videos/:id/retry', async (req, reply) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const { video } = await loadVideo(db, user.id, id, 'coach');
    if (video.status !== 'failed') throw conflict('Only failed videos can be retried');
    const { job, queueWarning } = await enqueueJob(id);
    return reply.code(202).send({ job, queueWarning });
  });

  app.patch('/videos/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const b = parse(patchBody, req.body);
    const { video } = await loadVideo(db, user.id, id, 'coach');
    if (b.version !== video.version) throw conflict('This video was changed by someone else. Reload and try again.', { video: publicVideo(video) });
    await checkGame(db, video.teamId, b.gameId);
    const [updated] = await db.update(videos).set({
      ...(b.title !== undefined && { title: b.title }),
      ...(b.gameId !== undefined && { gameId: b.gameId }),
      ...(b.videoStartAt !== undefined && { videoStartAt: b.videoStartAt === null ? null : new Date(b.videoStartAt).toISOString() }),
      version: video.version + 1, updatedAt: new Date().toISOString(),
    }).where(and(eq(videos.id, id), eq(videos.version, b.version))).returning();
    if (!updated) throw conflict('This video was changed by someone else. Reload and try again.');
    return { video: publicVideo(updated) };
  });

  /** Replace the video's quarter boundaries (manual labels or confirmed suggestions). */
  app.put('/videos/:id/periods', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const { periods } = parse(periodsBody, req.body);
    const { video } = await loadVideo(db, user.id, id, 'coach');
    if (video.durationMs === null) throw conflict('Quarters can be marked once the video has been processed');
    const sorted = [...periods].sort((a, b) => a.period - b.period);
    for (let i = 0; i < sorted.length; i++) {
      const p = sorted[i]!;
      if (sorted[i - 1]?.period === p.period) throw badRequest(`Period ${p.period} is listed twice`);
      if (p.startMs > video.durationMs || (p.endMs !== null && p.endMs > video.durationMs)) throw badRequest(`Period ${p.period} is outside the video`);
      if (p.endMs !== null && p.endMs <= p.startMs) throw badRequest(`Period ${p.period} ends before it starts`);
      const prev = sorted[i - 1];
      if (prev && prev.startMs >= p.startMs) throw badRequest(`Period ${p.period} must start after period ${prev.period}`);
      if (prev && prev.endMs !== null && prev.endMs > p.startMs) throw badRequest(`Period ${prev.period} overlaps period ${p.period}`);
    }
    await db.transaction(async (tx) => {
      await tx.delete(videoPeriods).where(eq(videoPeriods.videoId, id));
      if (sorted.length) await tx.insert(videoPeriods).values(sorted.map((p) => ({ ...p, videoId: id, updatedBy: user.id })));
    });
    return { periods: await db.select().from(videoPeriods).where(eq(videoPeriods.videoId, id)).orderBy(asc(videoPeriods.period)) };
  });

  /**
   * Everything placed on the video timeline. Tracked game events are positioned by their recorded
   * wall-clock time relative to `videoStartAt` (or their own video timestamp when they have one).
   */
  app.get('/videos/:id/timeline', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const { video } = await loadVideo(db, user.id, id);
    const periods = await db.select().from(videoPeriods).where(eq(videoPeriods.videoId, id)).orderBy(asc(videoPeriods.period));
    const videoNotes = await db.select().from(notes).where(eq(notes.videoId, id)).orderBy(asc(notes.videoMs));
    let events: unknown[] = [];
    let outside = 0;
    if (video.gameId) {
      const start = video.videoStartAt ? Date.parse(video.videoStartAt) : null;
      const rows = await db.select().from(gameEvents)
        .where(and(eq(gameEvents.gameId, video.gameId), isNull(gameEvents.voidedAt), ne(gameEvents.type, 'SUB_IN'), ne(gameEvents.type, 'SUB_OUT')))
        .orderBy(asc(gameEvents.recordedAt));
      const placed = [];
      for (const e of rows) {
        const ms = e.videoMs ?? (start !== null ? Date.parse(e.recordedAt) - start : null);
        if (ms === null) continue;
        if (ms < 0 || (video.durationMs !== null && ms > video.durationMs)) { outside++; continue; }
        placed.push({ id: e.id, type: e.type, playerId: e.playerId, team: e.team, value: e.value, turnoverType: e.turnoverType,
          period: e.period, clockMs: e.clockMs, recordedAt: e.recordedAt, videoMs: ms, placement: e.videoMs !== null ? 'video' : 'aligned' });
      }
      events = placed;
    }
    return {
      videoStartAt: video.videoStartAt, durationMs: video.durationMs, periods, breakSuggestions: video.breakSuggestions ?? [],
      events, eventsOutsideVideo: outside,
      notes: videoNotes.map((n) => ({ id: n.id, body: n.body, category: n.category, playerId: n.playerId, videoMs: n.videoMs, noteDate: n.noteDate, version: n.version })),
    };
  });

  async function sendObject(reply: FastifyReply, key: string, contentType: string, range: string | undefined, download?: string) {
    const signed = await storage.signedUrl(key, 3600, contentType);
    if (signed) return reply.redirect(signed, 302);
    const size = await storage.size(key);
    if (size === null) throw notFound('File not found in storage');
    reply.header('Accept-Ranges', 'bytes').header('Content-Type', contentType).header('Cache-Control', 'private, max-age=3600');
    if (download) reply.header('Content-Disposition', `attachment; filename="${download.replace(/["\\\r\n]/g, '_')}"`);
    const r = parseRange(range, size);
    if (r === 'invalid') return reply.code(416).header('Content-Range', `bytes */${size}`).send();
    if (r) {
      reply.code(206).header('Content-Range', `bytes ${r.start}-${r.end}/${size}`).header('Content-Length', r.end - r.start + 1);
      return reply.send(await storage.readStream(key, r));
    }
    reply.header('Content-Length', size);
    return reply.send(await storage.readStream(key));
  }

  /** Playback: the browser-friendly copy when one was made, otherwise the original. Supports Range. */
  app.get('/videos/:id/stream', async (req, reply) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const { video } = await loadVideo(db, user.id, id);
    const key = video.proxyKey ?? video.storageKey;
    if (!key) throw conflict('The video is still uploading');
    // MOV files with H.264 are MP4-compatible; labelling them video/mp4 lets every browser try them.
    const type = video.proxyKey || video.videoCodec === 'h264' ? 'video/mp4' : video.contentType;
    return sendObject(reply, key, type, req.headers.range);
  });

  app.get('/videos/:id/original', async (req, reply) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const { video } = await loadVideo(db, user.id, id);
    if (!video.storageKey) throw conflict('The video is still uploading');
    return sendObject(reply, video.storageKey, video.contentType, req.headers.range, video.originalFilename);
  });

  app.get('/videos/:id/poster.jpg', async (req, reply) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const { video } = await loadVideo(db, user.id, id);
    if (!video.posterKey) throw notFound('No poster yet');
    return sendObject(reply, video.posterKey, 'image/jpeg', undefined);
  });

  app.get('/videos/:id/sprite.jpg', async (req, reply) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const { video } = await loadVideo(db, user.id, id);
    if (!video.spriteKey) throw notFound('No thumbnails yet');
    return sendObject(reply, video.spriteKey, 'image/jpeg', undefined);
  });

  /**
   * Permanently delete a recording: the original, every derived file, staged upload parts, quarter
   * labels and segments. Notes stay (their text is the coach's), but lose their link to the video.
   */
  app.delete('/videos/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    parse(z.object({ confirm: z.literal(true, { error: 'Deletion must be confirmed' }) }), req.body ?? {});
    const { video } = await loadVideo(db, user.id, id, 'coach');
    const jobs = await db.select({ id: videoJobs.id }).from(videoJobs).where(eq(videoJobs.videoId, id));
    for (const j of jobs) await queue.remove(j.id).catch(() => {});
    const [n] = await db.select({ n: sql<number>`count(*)::int` }).from(notes).where(eq(notes.videoId, id));
    await db.delete(videos).where(eq(videos.id, id));
    // Files go after the row, so nothing can reach them once they start disappearing.
    await storage.deletePrefix(videoPrefix(video.teamId, id));
    await rm(stagingDir(config, id), { recursive: true, force: true });
    return { deleted: true, notesUnlinked: n?.n ?? 0 };
  });
}
