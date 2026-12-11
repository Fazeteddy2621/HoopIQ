import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { AppDeps } from '../app.ts';
import type { DB } from '../db/client.ts';
import { games, gameEvents, gamePlayers, players, notes, eventAudit } from '../db/schema.ts';
import { parse, teamParam, uuidParam } from '../lib/validate.ts';
import { requireUser, requireTeam, type Role } from '../lib/auth.ts';
import { badRequest, notFound } from '../lib/errors.ts';

async function loadGame(db: DB, userId: string, id: string, min: Role = 'viewer') {
  const g = await db.query.games.findFirst({ where: eq(games.id, id) });
  if (!g) throw notFound('Game not found');
  const role = await requireTeam(db, userId, g.teamId, min);
  return { game: g, role };
}

/** Score per game computed in SQL from non-voided events (same rules as the shared stats engine). */
const ourScore = sql<number>`coalesce(sum(case
  when ${gameEvents.type} = 'FG2_MADE' then 2 when ${gameEvents.type} = 'FG3_MADE' then 3 when ${gameEvents.type} = 'FT_MADE' then 1
  when ${gameEvents.type} = 'SCORE_ADJUST' and ${gameEvents.team} = 'us' then ${gameEvents.value} else 0 end), 0)::int`;
const oppScore = sql<number>`coalesce(sum(case
  when ${gameEvents.type} = 'OPP_SCORE' then ${gameEvents.value}
  when ${gameEvents.type} = 'SCORE_ADJUST' and ${gameEvents.team} = 'opp' then ${gameEvents.value} else 0 end), 0)::int`;

export default async function gameRoutes(app: FastifyInstance, { db }: AppDeps) {
  app.get('/teams/:teamId/games', async (req) => {
    const user = requireUser(req);
    const { teamId } = parse(teamParam, req.params);
    const { seasonId } = parse(z.object({ seasonId: z.uuid().optional() }), req.query);
    await requireTeam(db, user.id, teamId);
    const where = seasonId ? and(eq(games.teamId, teamId), eq(games.seasonId, seasonId)) : eq(games.teamId, teamId);
    const rows = await db
      .select({
        id: games.id, opponent: games.opponent, scheduledAt: games.scheduledAt, location: games.location,
        homeAway: games.homeAway, status: games.status, seasonId: games.seasonId, ourScore, oppScore,
      })
      .from(games)
      .leftJoin(gameEvents, and(eq(gameEvents.gameId, games.id), sql`${gameEvents.voidedAt} is null`))
      .where(where)
      .groupBy(games.id)
      .orderBy(desc(games.scheduledAt));
    return { games: rows };
  });

  app.get('/games/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const { game, role } = await loadGame(db, user.id, id);
    const roster = await db
      .select({
        playerId: gamePlayers.playerId, starter: gamePlayers.starter, jerseyNumber: gamePlayers.jerseyNumber,
        minutesOverrideMs: gamePlayers.minutesOverrideMs, firstName: players.firstName, lastName: players.lastName,
        position: players.position,
      })
      .from(gamePlayers)
      .innerJoin(players, eq(players.id, gamePlayers.playerId))
      .where(eq(gamePlayers.gameId, id));
    const events = await db.select().from(gameEvents).where(eq(gameEvents.gameId, id)).orderBy(asc(gameEvents.recordedAt));
    const gameNotes = await db.select().from(notes).where(eq(notes.gameId, id)).orderBy(asc(notes.createdAt));
    return { game: { ...game, role }, roster, events, notes: gameNotes };
  });

  app.get('/games/:id/audit', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    await loadGame(db, user.id, id);
    const rows = await db.select().from(eventAudit).where(eq(eventAudit.gameId, id)).orderBy(desc(eventAudit.at)).limit(500);
    return { audit: rows };
  });

  /** Reopen a final game for live editing. Requires explicit confirmation. */
  app.post('/games/:id/reopen', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    parse(z.object({ confirm: z.literal(true) }), req.body ?? {});
    const { game } = await loadGame(db, user.id, id, 'coach');
    if (game.status !== 'final') throw badRequest('Game is not final');
    const [g] = await db.update(games).set({ status: 'live', finalizedAt: null, version: game.version + 1, updatedAt: new Date().toISOString() })
      .where(eq(games.id, id)).returning();
    await db.insert(eventAudit).values({ gameId: id, action: 'reopen', userId: user.id });
    return { game: g };
  });

  /** Permanently delete a game and its events. Requires explicit confirmation. */
  app.delete('/games/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    parse(z.object({ confirm: z.literal(true) }), req.body ?? {});
    await loadGame(db, user.id, id, 'coach');
    await db.delete(games).where(eq(games.id, id));
    return { ok: true };
  });
}
