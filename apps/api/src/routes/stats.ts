import type { FastifyInstance } from 'fastify';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { gameEventSchema, gameStats, seasonStats, emptyPlayerSeason, type GameInput } from '@hoopiq/shared';
import type { AppDeps } from '../app.ts';
import type { DB } from '../db/client.ts';
import { games, gameEvents, gamePlayers, players } from '../db/schema.ts';
import { parse, teamParam, uuidParam } from '../lib/validate.ts';
import { requireUser, requireTeam } from '../lib/auth.ts';
import { notFound } from '../lib/errors.ts';

const seasonQuery = z.object({ seasonId: z.uuid().optional() });

/**
 * Load a team's FINAL games (optionally one season) with events and rosters, and aggregate
 * them with the shared stats engine — the exact code the live tracker uses on the device.
 */
export async function loadSeason(db: DB, teamId: string, seasonId?: string) {
  const gameRows = await db.select().from(games)
    .where(and(eq(games.teamId, teamId), eq(games.status, 'final'), seasonId ? eq(games.seasonId, seasonId) : undefined))
    .orderBy(asc(games.scheduledAt));
  const ids = gameRows.map((g) => g.id);
  const [events, roster] = ids.length
    ? await Promise.all([
      db.select().from(gameEvents).where(inArray(gameEvents.gameId, ids)),
      db.select().from(gamePlayers).where(inArray(gamePlayers.gameId, ids)),
    ])
    : [[], []];
  const inputs: GameInput[] = gameRows.map((g) => ({
    id: g.id, scheduledAt: g.scheduledAt, opponent: g.opponent, homeAway: g.homeAway, location: g.location, status: g.status,
    settings: g.settings, clock: g.clock,
    events: events.filter((e) => e.gameId === g.id).map((e) => gameEventSchema.parse(e)),
    roster: roster.filter((r) => r.gameId === g.id),
  }));
  return seasonStats(inputs.map(gameStats));
}

export default async function statsRoutes(app: FastifyInstance, { db }: AppDeps) {
  /** Team season: record, team totals/averages, period scoring, every player's season line and game log. */
  app.get('/teams/:teamId/stats', async (req) => {
    const user = requireUser(req);
    const { teamId } = parse(teamParam, req.params);
    const { seasonId } = parse(seasonQuery, req.query);
    await requireTeam(db, user.id, teamId);
    const [season, roster] = await Promise.all([
      loadSeason(db, teamId, seasonId),
      db.select({ id: players.id, firstName: players.firstName, lastName: players.lastName, jerseyNumber: players.jerseyNumber, position: players.position, archivedAt: players.archivedAt })
        .from(players).where(eq(players.teamId, teamId)),
    ]);
    return { season, players: roster };
  });

  /** One player's season line and game-by-game log (empty line when they haven't played). */
  app.get('/players/:id/stats', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const { seasonId } = parse(seasonQuery, req.query);
    const p = await db.query.players.findFirst({ where: eq(players.id, id) });
    if (!p) throw notFound('Player not found');
    await requireTeam(db, user.id, p.teamId);
    const season = await loadSeason(db, p.teamId, seasonId);
    return {
      player: season.players.find((x) => x.playerId === id) ?? emptyPlayerSeason(id),
      teamGames: season.games.length,
    };
  });
}
