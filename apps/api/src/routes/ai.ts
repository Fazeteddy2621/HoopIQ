import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { STAT_EVENT_TYPES, TURNOVER_TYPES } from '@hoopiq/shared';
import type { AppDeps } from '../app.ts';
import type { DB } from '../db/client.ts';
import {
  aiRuns, aiEvents, playerTracks, videos, videoPeriods, games, gameEvents, gamePlayers, players, eventAudit,
} from '../db/schema.ts';
import { parse, uuidParam } from '../lib/validate.ts';
import { requireUser, requireTeam } from '../lib/auth.ts';
import { HttpError, badRequest, conflict, notFound } from '../lib/errors.ts';
import type { Storage } from '../video/storage.ts';
import type { VideoQueue } from '../video/queue.ts';
import type { AiProvider } from '../ai/provider.ts';
import { estimateCost } from '../ai/analyze.ts';
import { aiUnavailableReason } from '../ai/index.ts';
import { syncClipForAiEvent } from '../ai/clips.ts';
import { loadVideo } from './videos.ts';

export interface AiDeps extends AppDeps { storage: Storage; queue: VideoQueue; ai: AiProvider }

export const aiUnavailable = () => new HttpError(503, 'HoopIQ AI is not configured on this server, so nothing was analysed. An administrator can enable it by setting ANTHROPIC_API_KEY (see API_SETUP.md).', 'ai_unavailable');

const rangeQuery = z.object({ startMs: z.coerce.number().int().min(0).optional(), endMs: z.coerce.number().int().min(1).optional() });
const startBody = z.object({
  startMs: z.int().min(0).optional(),
  endMs: z.int().min(1).optional(),
  ourJersey: z.string().trim().min(2).max(80),
  oppJersey: z.string().trim().min(2).max(80),
});
const confirmBody = z.object({
  /** null = a team / unattributed event. */
  playerId: z.uuid().nullable(),
  /** A different type than suggested = a manual correction. */
  type: z.enum([...STAT_EVENT_TYPES, 'OPP_SCORE']).optional(),
  turnoverType: z.enum(TURNOVER_TYPES).nullable().optional(),
  value: z.int().min(1).max(3).nullable().optional(),
  period: z.int().min(1).max(20),
  clockMs: z.int().min(0),
  /** Required to change a game that is already final. */
  confirmFinal: z.boolean().default(false),
  /** Record it even though a similar event is already in the box score. */
  allowDuplicate: z.boolean().default(false),
  /** Instead of recording, mark the suggestion as the same play as this existing event. */
  linkEventId: z.uuid().optional(),
});
const rejectBody = z.object({ reason: z.string().trim().max(200).optional() });
const reopenBody = z.object({ confirmFinal: z.boolean().default(false) });
const trackBody = z.object({ playerId: z.uuid().nullable() });
const eventsQuery = z.object({ status: z.enum(['suggested', 'confirmed', 'rejected']).optional() });

/** Window around an AI event where an already-recorded event of the same kind is probably the same play. */
const DUPLICATE_WINDOW_MS = 10_000;

/** Period from the coach-confirmed quarters, and the game clock estimated from elapsed video time. */
export function placeInGame(videoMs: number, periods: { period: number; startMs: number; endMs: number | null }[], settings: { periods: number; periodMinutes: number; overtimeMinutes: number }) {
  const p = [...periods].sort((a, b) => a.startMs - b.startMs).filter((x) => x.startMs <= videoMs).pop();
  if (!p || (p.endMs !== null && videoMs > p.endMs)) return null;
  const lenMs = (p.period > settings.periods ? settings.overtimeMinutes : settings.periodMinutes) * 60_000;
  return { period: p.period, clockMs: Math.max(0, Math.round(lenMs - (videoMs - p.startMs))), clockEstimated: true };
}

async function eventWithAccess(db: DB, userId: string, id: string, min: 'viewer' | 'coach' = 'viewer') {
  const ev = await db.query.aiEvents.findFirst({ where: eq(aiEvents.id, id) });
  if (!ev) throw notFound('AI event not found');
  await requireTeam(db, userId, ev.teamId, min).catch((e) => { if (e instanceof HttpError && e.status === 404) throw notFound('AI event not found'); throw e; });
  return ev;
}

export default async function aiRoutes(app: FastifyInstance, { db, config, queue, ai }: AiDeps) {
  /** Honest status: is AI actually available here, and with which provider/model. */
  app.get('/ai/status', async (req) => {
    requireUser(req);
    return {
      /** Whether the app shows AI features at all (AI_FEATURES=on). */
      enabled: config.ai.enabled,
      configured: ai.configured, provider: ai.name, model: ai.configured ? ai.model : null,
      features: { videoAnalysis: ai.configured, chat: ai.configured, reports: ai.configured },
      analysis: {
        frameFps: config.ai.frameFps, frameWidth: config.ai.frameWidth, windowFrames: config.ai.windowFrames,
        inputPricePerMTok: config.ai.inputPricePerMTok, outputPricePerMTok: config.ai.outputPricePerMTok, maxRunCostUsd: config.ai.maxRunCostUsd,
      },
      reason: ai.configured ? null : aiUnavailableReason(config) ?? 'AI is not available on this server.',
    };
  });

  app.get('/videos/:id/analysis/estimate', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const q = parse(rangeQuery, req.query);
    const { video } = await loadVideo(db, user.id, id);
    if (!video.durationMs) throw conflict('The video has not finished processing yet');
    const startMs = q.startMs ?? 0;
    const endMs = Math.min(q.endMs ?? video.durationMs, video.durationMs);
    if (endMs <= startMs) throw badRequest('The end must be after the start');
    return { configured: ai.configured, model: ai.configured ? ai.model : null, startMs, endMs, ...estimateCost(config, startMs, endMs, video.width, video.height), maxRunCostUsd: config.ai.maxRunCostUsd };
  });

  /** Everything about AI on one video: runs (newest first), event counts, last jersey descriptions. */
  app.get('/videos/:id/analysis', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    await loadVideo(db, user.id, id);
    const runs = await db.select().from(aiRuns).where(eq(aiRuns.videoId, id)).orderBy(desc(aiRuns.queuedAt));
    const counts = await db.select({ status: aiEvents.status, identity: aiEvents.identity, n: sql<number>`count(*)::int` })
      .from(aiEvents).where(eq(aiEvents.videoId, id)).groupBy(aiEvents.status, aiEvents.identity);
    const sum = (f: (c: typeof counts[number]) => boolean) => counts.filter(f).reduce((n, c) => n + c.n, 0);
    return {
      configured: ai.configured,
      runs,
      counts: {
        suggested: sum((c) => c.status === 'suggested'), confirmed: sum((c) => c.status === 'confirmed'),
        rejected: sum((c) => c.status === 'rejected'), unidentified: sum((c) => c.status === 'suggested' && c.identity === 'unidentified'),
      },
    };
  });

  app.post('/videos/:id/analysis', async (req, reply) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const body = parse(startBody, req.body);
    const { video } = await loadVideo(db, user.id, id, 'coach');
    if (!ai.configured) throw aiUnavailable();
    if (video.status !== 'ready' || !video.durationMs) throw conflict('The video must finish processing before it can be analysed');
    const startMs = body.startMs ?? 0;
    const endMs = Math.min(body.endMs ?? video.durationMs, video.durationMs);
    if (endMs - startMs < 2000) throw badRequest('Choose at least 2 seconds of video');
    const active = await db.query.aiRuns.findFirst({ where: and(eq(aiRuns.videoId, id), inArray(aiRuns.status, ['queued', 'running'])) });
    if (active) throw conflict('An analysis of this video is already in progress');
    const est = estimateCost(config, startMs, endMs, video.width, video.height);
    if (est.costUsd > config.ai.maxRunCostUsd) {
      throw badRequest(`This range would cost about $${est.costUsd.toFixed(2)}, above the server limit of $${config.ai.maxRunCostUsd}. Analyse a shorter range (for example one quarter).`);
    }
    const [run] = await db.insert(aiRuns).values({
      videoId: id, teamId: video.teamId, provider: ai.name, model: ai.model, startMs, endMs, doneMs: startMs,
      ourJersey: body.ourJersey, oppJersey: body.oppJersey, windowsTotal: est.windows,
      usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, requests: 0, costUsd: 0 }, requestedBy: user.id,
    }).returning();
    let queueWarning: string | null = null;
    try { await queue.enqueueAnalysis(run!.id, 0); } catch (e) {
      app.log.error({ err: e }, 'could not reach the job queue');
      queueWarning = 'Analysis is saved, but the background worker cannot be reached right now. It will start when the worker is available.';
    }
    return reply.code(202).send({ run, estimate: est, queueWarning });
  });

  async function runWithAccess(userId: string, id: string) {
    const run = await db.query.aiRuns.findFirst({ where: eq(aiRuns.id, id) });
    if (!run) throw notFound('Analysis not found');
    await requireTeam(db, userId, run.teamId, 'coach').catch((e) => { if (e instanceof HttpError && e.status === 404) throw notFound('Analysis not found'); throw e; });
    return run;
  }

  /** Retry a failed run: it resumes after the last analysed window (finished windows are not paid for twice). */
  app.post('/ai-runs/:id/retry', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const run = await runWithAccess(user.id, id);
    if (!ai.configured) throw aiUnavailable();
    if (run.status !== 'failed' && run.status !== 'cancelled') throw conflict('Only a failed or cancelled analysis can be retried');
    const active = await db.query.aiRuns.findFirst({ where: and(eq(aiRuns.videoId, run.videoId), inArray(aiRuns.status, ['queued', 'running'])) });
    if (active) throw conflict('Another analysis of this video is in progress');
    const [updated] = await db.update(aiRuns).set({ status: 'queued', error: null, finishedAt: null, updatedAt: new Date().toISOString() }).where(eq(aiRuns.id, id)).returning();
    await queue.enqueueAnalysis(id, run.attempts);
    return { run: updated };
  });

  app.post('/ai-runs/:id/cancel', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const run = await runWithAccess(user.id, id);
    if (run.status !== 'queued' && run.status !== 'running') throw conflict('This analysis is not running');
    const [updated] = await db.update(aiRuns).set({ status: 'cancelled', finishedAt: new Date().toISOString(), error: 'Cancelled. Results so far are kept.', updatedAt: new Date().toISOString() }).where(eq(aiRuns.id, id)).returning();
    return { run: updated };
  });

  /** The review queue for a video, with a suggested game placement for each event. */
  app.get('/videos/:id/ai-events', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const { status } = parse(eventsQuery, req.query);
    const { video } = await loadVideo(db, user.id, id);
    const rows = await db.select().from(aiEvents).where(and(eq(aiEvents.videoId, id), status ? eq(aiEvents.status, status) : undefined)).orderBy(asc(aiEvents.videoMs));
    const periods = await db.select().from(videoPeriods).where(eq(videoPeriods.videoId, id));
    const game = video.gameId ? await db.query.games.findFirst({ where: eq(games.id, video.gameId) }) : null;
    const roster = game
      ? await db.select({ playerId: gamePlayers.playerId, jerseyNumber: gamePlayers.jerseyNumber, firstName: players.firstName, lastName: players.lastName })
        .from(gamePlayers).innerJoin(players, eq(players.id, gamePlayers.playerId)).where(eq(gamePlayers.gameId, game.id))
      : [];
    return {
      game: game ? { id: game.id, opponent: game.opponent, status: game.status, settings: game.settings } : null,
      roster,
      events: rows.map((e) => ({ ...e, placement: game ? placeInGame(e.videoMs, periods, game.settings) : null })),
    };
  });

  /**
   * Confirm a suggestion into the official record. Runs in one transaction with the suggestion row
   * locked; the unique index on game_events.ai_event_id guarantees it is counted at most once.
   */
  app.post('/ai-events/:id/confirm', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const body = parse(confirmBody, req.body);
    const ev0 = await eventWithAccess(db, user.id, id, 'coach');
    const video = (await db.query.videos.findFirst({ where: eq(videos.id, ev0.videoId) }))!;
    if (!video.gameId) throw conflict('Link this video to its game before confirming events into the box score');
    return db.transaction(async (tx) => {
      const [ev] = await tx.select().from(aiEvents).where(eq(aiEvents.id, id)).for('update');
      if (!ev) throw notFound('AI event not found');
      if (ev.status === 'confirmed') throw conflict('This event has already been confirmed');
      if (ev.status === 'rejected') throw conflict('This event was rejected. Reopen it first.');
      const game = (await tx.query.games.findFirst({ where: eq(games.id, video.gameId!) }))!;
      if (game.status === 'final' && !body.confirmFinal) {
        throw new HttpError(409, 'This game is final. Confirm that you want to change its official statistics.', 'game_final');
      }
      const type = body.type ?? ev.type;
      if (type === 'OPP_SCORE' && body.playerId) throw badRequest('Opponent scoring is recorded for the team, not a player');
      if (body.playerId) {
        const gp = await tx.query.gamePlayers.findFirst({ where: and(eq(gamePlayers.gameId, game.id), eq(gamePlayers.playerId, body.playerId)) });
        if (!gp) throw badRequest('That player is not on the roster for this game');
      }
      const value = type === 'OPP_SCORE' ? (body.value ?? ev.value ?? null) : null;
      if (type === 'OPP_SCORE' && !value) throw badRequest('Opponent scoring needs the points (1, 2 or 3)');
      const turnoverType = type === 'TOV' ? (body.turnoverType ?? ev.turnoverType ?? null) : null;
      const now = new Date().toISOString();
      const corrected = type !== ev.type || (body.playerId ?? null) !== (ev.suggestedPlayerId ?? null);

      if (body.linkEventId) {
        // Same play is already in the box score (tracked live): link instead of counting it twice.
        const existing = await tx.query.gameEvents.findFirst({ where: and(eq(gameEvents.id, body.linkEventId), eq(gameEvents.gameId, game.id), isNull(gameEvents.voidedAt)) });
        if (!existing) throw badRequest('The event to link to is not in this game');
        await tx.update(aiEvents).set({
          status: 'confirmed', reviewedBy: user.id, reviewedAt: now, confirmedType: existing.type, confirmedPlayerId: existing.playerId,
          corrected, gameEventId: existing.id, matchedExisting: true,
        }).where(eq(aiEvents.id, id));
        await syncClipForAiEvent(tx, id, game.id, video.durationMs, user.id);
        return { aiEvent: await tx.query.aiEvents.findFirst({ where: eq(aiEvents.id, id) }), gameEventId: existing.id, linked: true };
      }

      if (!body.allowDuplicate) {
        const start = video.videoStartAt ? Date.parse(video.videoStartAt) : null;
        const same = await tx.select().from(gameEvents).where(and(eq(gameEvents.gameId, game.id), eq(gameEvents.type, type), isNull(gameEvents.voidedAt)));
        const near = same.filter((g) => {
          if (body.playerId && g.playerId && g.playerId !== body.playerId) return false;
          const ms = g.videoMs ?? (start !== null ? Date.parse(g.recordedAt) - start : null);
          if (ms !== null) return Math.abs(ms - ev.videoMs) <= DUPLICATE_WINDOW_MS;
          return g.period === body.period && Math.abs(g.clockMs - body.clockMs) <= DUPLICATE_WINDOW_MS;
        });
        if (near.length) {
          throw new HttpError(409, 'A matching event is already in the box score. Link to it, or record this one as a separate play.', 'possible_duplicate',
            { candidates: near.map((g) => ({ id: g.id, type: g.type, playerId: g.playerId, period: g.period, clockMs: g.clockMs, source: g.source })) });
        }
      }

      const gameEventId = randomUUID();
      await tx.insert(gameEvents).values({
        id: gameEventId, gameId: game.id, type, playerId: body.playerId, period: body.period, clockMs: body.clockMs, value,
        team: null, turnoverType, source: 'ai_confirmed', aiEventId: id, videoMs: ev.videoMs, recordedAt: now, recordedBy: user.id,
      });
      await tx.insert(eventAudit).values({
        gameId: game.id, eventId: gameEventId, action: 'record', userId: user.id,
        detail: { type, playerId: body.playerId, source: 'ai_confirmed', aiEventId: id, corrected, afterFinal: game.status === 'final' },
      });
      await tx.update(aiEvents).set({
        status: 'confirmed', reviewedBy: user.id, reviewedAt: now, confirmedType: type, confirmedPlayerId: body.playerId,
        corrected, gameEventId, matchedExisting: false,
      }).where(eq(aiEvents.id, id));
      await syncClipForAiEvent(tx, id, game.id, video.durationMs, user.id);
      return { aiEvent: await tx.query.aiEvents.findFirst({ where: eq(aiEvents.id, id) }), gameEventId, linked: false };
    });
  });

  app.post('/ai-events/:id/reject', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const { reason } = parse(rejectBody, req.body ?? {});
    const ev = await eventWithAccess(db, user.id, id, 'coach');
    if (ev.status === 'confirmed') throw conflict('This event is in the box score. Reopen it first to undo the confirmation.');
    const video = (await db.query.videos.findFirst({ where: eq(videos.id, ev.videoId) }))!;
    return db.transaction(async (tx) => {
      await tx.update(aiEvents).set({ status: 'rejected', reviewedBy: user.id, reviewedAt: new Date().toISOString(), rejectReason: reason ?? null }).where(eq(aiEvents.id, id));
      await syncClipForAiEvent(tx, id, video.gameId, video.durationMs, user.id);
      return { aiEvent: await tx.query.aiEvents.findFirst({ where: eq(aiEvents.id, id) }) };
    });
  });

  /** Undo a review. Undoing a confirmation voids the official event it created (never deletes it). */
  app.post('/ai-events/:id/reopen', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const { confirmFinal } = parse(reopenBody, req.body ?? {});
    const ev = await eventWithAccess(db, user.id, id, 'coach');
    if (ev.status === 'suggested') return { aiEvent: ev };
    const video = (await db.query.videos.findFirst({ where: eq(videos.id, ev.videoId) }))!;
    return db.transaction(async (tx) => {
      if (ev.status === 'confirmed' && ev.gameEventId && !ev.matchedExisting) {
        const ge = await tx.query.gameEvents.findFirst({ where: eq(gameEvents.id, ev.gameEventId) });
        if (ge && !ge.voidedAt) {
          const game = (await tx.query.games.findFirst({ where: eq(games.id, ge.gameId) }))!;
          if (game.status === 'final' && !confirmFinal) throw new HttpError(409, 'This game is final. Confirm that you want to change its official statistics.', 'game_final');
          const now = new Date().toISOString();
          await tx.update(gameEvents).set({ voidedAt: now, voidReason: 'AI confirmation undone', voidedBy: user.id }).where(eq(gameEvents.id, ge.id));
          await tx.insert(eventAudit).values({ gameId: ge.gameId, eventId: ge.id, action: 'void', userId: user.id, detail: { reason: 'AI confirmation undone', aiEventId: id, afterFinal: game.status === 'final' } });
        }
      }
      await tx.update(aiEvents).set({
        status: 'suggested', reviewedBy: null, reviewedAt: null, confirmedType: null, confirmedPlayerId: null, corrected: false,
        gameEventId: null, matchedExisting: false, rejectReason: null,
      }).where(eq(aiEvents.id, id));
      await syncClipForAiEvent(tx, id, video.gameId, video.durationMs, user.id);
      return { aiEvent: await tx.query.aiEvents.findFirst({ where: eq(aiEvents.id, id) }) };
    });
  });

  /** Players seen in the video, by window. */
  app.get('/videos/:id/tracks', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    await loadVideo(db, user.id, id);
    return { tracks: await db.select().from(playerTracks).where(eq(playerTracks.videoId, id)).orderBy(asc(playerTracks.firstMs)) };
  });

  /**
   * Correct who a tracked player is. Unreviewed suggestions made from this track follow the correction;
   * events a person already reviewed are never changed.
   */
  app.patch('/tracks/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const { playerId } = parse(trackBody, req.body);
    const track = await db.query.playerTracks.findFirst({ where: eq(playerTracks.id, id) });
    if (!track) throw notFound('Track not found');
    const { video } = await loadVideo(db, user.id, track.videoId, 'coach');
    if (playerId) {
      const p = await db.query.players.findFirst({ where: and(eq(players.id, playerId), eq(players.teamId, video.teamId)) });
      if (!p) throw badRequest('Player is not on this team');
    }
    return db.transaction(async (tx) => {
      await tx.update(playerTracks).set({
        playerId, identity: playerId ? 'corrected' : 'unidentified', identityReason: playerId ? 'Set by a coach' : 'Cleared by a coach', correctedBy: user.id,
        team: playerId ? 'us' : track.team,
      }).where(eq(playerTracks.id, id));
      const affected = await tx.select({ id: aiEvents.id }).from(aiEvents).where(and(eq(aiEvents.trackId, id), eq(aiEvents.status, 'suggested')));
      for (const a of affected) {
        await tx.update(aiEvents).set({
          suggestedPlayerId: playerId, identity: playerId ? 'identified' : 'unidentified',
          identityReason: playerId ? 'Player set by a coach' : 'Player cleared by a coach', ...(playerId ? { team: 'us' as const } : {}),
        }).where(eq(aiEvents.id, a.id));
        await syncClipForAiEvent(tx, a.id, video.gameId, video.durationMs, user.id);
      }
      return { track: await tx.query.playerTracks.findFirst({ where: eq(playerTracks.id, id) }), updatedEvents: affected.length };
    });
  });
}
