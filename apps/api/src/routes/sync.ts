import type { FastifyInstance } from 'fastify';
import { and, eq, isNull } from 'drizzle-orm';
import { syncRequestSchema, type SyncOp, type SyncResult } from '@hoopiq/shared';
import type { AppDeps } from '../app.ts';
import type { DB } from '../db/client.ts';
import { games, gameEvents, gamePlayers, players, seasons, syncOps, eventAudit, notes, videos } from '../db/schema.ts';
import { parse } from '../lib/validate.ts';
import { requireUser, requireTeam } from '../lib/auth.ts';
import { HttpError } from '../lib/errors.ts';

type Tx = Parameters<Parameters<DB['transaction']>[0]>[0];

/** A rejection that is recorded against the op and reported back to the device. */
class Reject extends Error {
  constructor(public code: NonNullable<SyncResult['code']>, message: string) { super(message); }
}

async function gameFor(tx: Tx, userId: string, gameId: string) {
  const g = await tx.query.games.findFirst({ where: eq(games.id, gameId) });
  if (!g) throw new Reject('not_found', 'Game not found');
  try {
    await requireTeam(tx as unknown as DB, userId, g.teamId, 'coach');
  } catch {
    throw new Reject('forbidden', 'You do not have permission to edit this game');
  }
  return g;
}

function assertEditable(g: { status: string }, confirmFinal: boolean) {
  if (g.status === 'final' && !confirmFinal) {
    throw new Reject('game_final', 'This game is final. Confirm the correction to change its statistics.');
  }
}

async function applyOp(tx: Tx, userId: string, op: SyncOp): Promise<string | null> {
  switch (op.kind) {
    case 'game.create': {
      const g = op.game;
      try { await requireTeam(tx as unknown as DB, userId, g.teamId, 'coach'); } catch { throw new Reject('forbidden', 'No access to this team'); }
      const existing = await tx.query.games.findFirst({ where: eq(games.id, g.id) });
      if (existing) {
        if (existing.teamId !== g.teamId) throw new Reject('conflict', 'Game id already used');
        return g.id;
      }
      const season = await tx.query.seasons.findFirst({ where: and(eq(seasons.id, g.seasonId), eq(seasons.teamId, g.teamId)) });
      if (!season) throw new Reject('invalid', 'Season does not belong to this team');
      const starters = g.roster.filter((r) => r.starter).length;
      if (starters > 5) throw new Reject('invalid', 'A starting lineup has at most 5 players');
      const ids = [...new Set(g.roster.map((r) => r.playerId))];
      if (ids.length !== g.roster.length) throw new Reject('invalid', 'Duplicate player in game roster');
      for (const pid of ids) {
        const p = await tx.query.players.findFirst({ where: and(eq(players.id, pid), eq(players.teamId, g.teamId), isNull(players.archivedAt)) });
        if (!p) throw new Reject('invalid', 'Roster contains a player who is not on this team (or is archived)');
      }
      await tx.insert(games).values({
        id: g.id, teamId: g.teamId, seasonId: g.seasonId, opponent: g.opponent, scheduledAt: g.scheduledAt,
        location: g.location, homeAway: g.homeAway, info: g.info, settings: g.settings,
      });
      if (g.roster.length) {
        await tx.insert(gamePlayers).values(g.roster.map((r) => ({ gameId: g.id, playerId: r.playerId, starter: r.starter, jerseyNumber: r.jerseyNumber })));
      }
      await tx.insert(eventAudit).values({ gameId: g.id, action: 'game_update', userId, detail: { created: true } });
      return g.id;
    }

    case 'game.meta': {
      const g = await gameFor(tx, userId, op.gameId);
      if (g.version !== op.baseVersion) {
        throw new Reject('conflict', 'This game was edited on another device. Reload to see the latest details, then reapply your change.');
      }
      await tx.update(games).set({ ...op.patch, version: g.version + 1, updatedAt: new Date().toISOString() }).where(eq(games.id, g.id));
      await tx.insert(eventAudit).values({ gameId: g.id, action: 'game_update', userId, detail: { patch: op.patch, fromVersion: g.version } });
      return g.id;
    }

    case 'game.state': {
      const g = await gameFor(tx, userId, op.gameId);
      if (g.status === 'final' && op.status !== 'final') {
        throw new Reject('game_final', 'This game has already been finalized.');
      }
      const patch: Partial<typeof games.$inferInsert> = {};
      // Clock: last write wins by the device timestamp of the op.
      if (!g.clockUpdatedAt || new Date(op.createdAt) >= new Date(g.clockUpdatedAt)) {
        patch.clock = op.clock;
        patch.clockUpdatedAt = op.createdAt;
      }
      if (op.status === 'live' && g.status === 'scheduled') {
        patch.status = 'live';
        patch.startedAt = op.createdAt;
      }
      if (op.status === 'final' && g.status !== 'final') {
        patch.status = 'final';
        patch.finalizedAt = op.createdAt;
        patch.startedAt = g.startedAt ?? op.createdAt;
        await tx.insert(eventAudit).values({ gameId: g.id, action: 'finalize', userId });
      }
      if (Object.keys(patch).length) {
        await tx.update(games).set({ ...patch, updatedAt: new Date().toISOString() }).where(eq(games.id, g.id));
      }
      return g.id;
    }

    case 'game.roster': {
      const g = await gameFor(tx, userId, op.gameId);
      const p = await tx.query.players.findFirst({ where: and(eq(players.id, op.playerId), eq(players.teamId, g.teamId)) });
      if (!p) throw new Reject('invalid', 'Player is not on this team');
      await tx.insert(gamePlayers).values({ gameId: g.id, playerId: op.playerId, jerseyNumber: op.jerseyNumber, starter: op.starter })
        .onConflictDoNothing();
      return g.id;
    }

    case 'game.minutes': {
      const g = await gameFor(tx, userId, op.gameId);
      assertEditable(g, op.confirmFinal);
      const gp = await tx.query.gamePlayers.findFirst({ where: and(eq(gamePlayers.gameId, g.id), eq(gamePlayers.playerId, op.playerId)) });
      if (!gp) throw new Reject('invalid', 'Player is not in this game');
      await tx.update(gamePlayers).set({ minutesOverrideMs: op.minutesOverrideMs })
        .where(and(eq(gamePlayers.gameId, g.id), eq(gamePlayers.playerId, op.playerId)));
      await tx.insert(eventAudit).values({
        gameId: g.id, action: 'minutes_override', userId,
        detail: { playerId: op.playerId, from: gp.minutesOverrideMs, to: op.minutesOverrideMs },
      });
      return g.id;
    }

    case 'event.record': {
      const e = op.event;
      const g = await gameFor(tx, userId, e.gameId);
      assertEditable(g, op.confirmFinal);
      const existing = await tx.query.gameEvents.findFirst({ where: eq(gameEvents.id, e.id) });
      if (existing) {
        if (existing.gameId !== e.gameId) throw new Reject('conflict', 'Event id already used in another game');
        return g.id; // same event re-sent: already counted, never twice
      }
      if (e.playerId) {
        const gp = await tx.query.gamePlayers.findFirst({ where: and(eq(gamePlayers.gameId, g.id), eq(gamePlayers.playerId, e.playerId)) });
        if (!gp) throw new Reject('invalid', 'That player is not on the roster for this game');
      }
      if (e.correctsEventId) {
        const orig = await tx.query.gameEvents.findFirst({ where: and(eq(gameEvents.id, e.correctsEventId), eq(gameEvents.gameId, g.id)) });
        if (!orig) throw new Reject('invalid', 'The event being corrected does not exist in this game');
      }
      if (e.aiEventId) {
        const dup = await tx.query.gameEvents.findFirst({ where: and(eq(gameEvents.aiEventId, e.aiEventId), isNull(gameEvents.voidedAt)) });
        if (dup) throw new Reject('conflict', 'This AI detection has already been confirmed');
      }
      await tx.insert(gameEvents).values({
        id: e.id, gameId: e.gameId, type: e.type, playerId: e.playerId, period: e.period, clockMs: e.clockMs,
        value: e.value, team: e.team, turnoverType: e.turnoverType, source: e.source, correctsEventId: e.correctsEventId,
        aiEventId: e.aiEventId, videoMs: e.videoMs, recordedAt: e.recordedAt, recordedBy: userId,
        voidedAt: e.voidedAt, voidReason: e.voidReason, voidedBy: e.voidedAt ? userId : null,
      });
      await tx.insert(eventAudit).values({
        gameId: g.id, eventId: e.id, action: 'record', userId,
        detail: { type: e.type, playerId: e.playerId, source: e.source, correctsEventId: e.correctsEventId, afterFinal: g.status === 'final' },
      });
      return g.id;
    }

    case 'event.void': {
      const g = await gameFor(tx, userId, op.gameId);
      assertEditable(g, op.confirmFinal);
      const ev = await tx.query.gameEvents.findFirst({ where: and(eq(gameEvents.id, op.eventId), eq(gameEvents.gameId, g.id)) });
      if (!ev) throw new Reject('not_found', 'Event not found in this game');
      if (ev.voidedAt) return g.id; // already undone: idempotent
      await tx.update(gameEvents).set({ voidedAt: op.createdAt, voidReason: op.reason, voidedBy: userId }).where(eq(gameEvents.id, ev.id));
      await tx.insert(eventAudit).values({ gameId: g.id, eventId: ev.id, action: 'void', userId, detail: { reason: op.reason, afterFinal: g.status === 'final' } });
      return g.id;
    }

    case 'note.create': {
      const n = op.note;
      try { await requireTeam(tx as unknown as DB, userId, n.teamId, 'coach'); } catch { throw new Reject('forbidden', 'No access to this team'); }
      if (n.playerId) {
        const p = await tx.query.players.findFirst({ where: and(eq(players.id, n.playerId), eq(players.teamId, n.teamId)) });
        if (!p) throw new Reject('invalid', 'Player is not on this team');
      }
      if (n.gameId) {
        const gm = await tx.query.games.findFirst({ where: and(eq(games.id, n.gameId), eq(games.teamId, n.teamId)) });
        if (!gm) throw new Reject('invalid', 'Game is not on this team');
      }
      if (n.videoId) {
        const v = await tx.query.videos.findFirst({ where: and(eq(videos.id, n.videoId), eq(videos.teamId, n.teamId)) });
        if (!v) throw new Reject('invalid', 'Video is not on this team');
      }
      if ((n.videoId === null) !== (n.videoMs === null)) throw new Reject('invalid', 'A video note needs both the video and the time');
      await tx.insert(notes).values({ ...n, authorId: userId }).onConflictDoNothing();
      return n.gameId;
    }
  }
}

export default async function syncRoutes(app: FastifyInstance, { db }: AppDeps) {
  /**
   * Apply a batch of ops in order. Each op runs in its own transaction and is
   * recorded in the op ledger, so a retried batch re-applies nothing.
   */
  app.post('/sync', async (req) => {
    const user = requireUser(req);
    const { ops } = parse(syncRequestSchema, req.body);
    const results: SyncResult[] = [];
    for (const op of ops) {
      const seen = await db.query.syncOps.findFirst({ where: eq(syncOps.opId, op.opId) });
      if (seen) {
        if (seen.userId !== user.id) throw new HttpError(409, 'Operation id collision', 'conflict');
        results.push(seen.status === 'applied'
          ? { opId: op.opId, status: 'duplicate' }
          : { opId: op.opId, status: 'rejected', code: (seen.error?.split(':')[0] as SyncResult['code']) ?? 'invalid', message: seen.error?.split(':').slice(1).join(':') });
        continue;
      }
      try {
        await db.transaction(async (tx) => {
          const gameId = await applyOp(tx, user.id, op);
          await tx.insert(syncOps).values({ opId: op.opId, userId: user.id, gameId: gameId ?? null, status: 'applied' });
        });
        results.push({ opId: op.opId, status: 'applied' });
      } catch (e) {
        if (!(e instanceof Reject)) throw e;
        await db.insert(syncOps).values({ opId: op.opId, userId: user.id, status: 'rejected', error: `${e.code}:${e.message}` }).onConflictDoNothing();
        results.push({ opId: op.opId, status: 'rejected', code: e.code, message: e.message });
      }
    }
    return { results };
  });
}
