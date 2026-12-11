import type { FastifyInstance } from 'fastify';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { playerCreateSchema, playerUpdateSchema } from '@hoopiq/shared';
import type { AppDeps } from '../app.ts';
import type { DB } from '../db/client.ts';
import { players, gameEvents, gamePlayers } from '../db/schema.ts';
import { parse, teamParam, uuidParam } from '../lib/validate.ts';
import { requireUser, requireTeam } from '../lib/auth.ts';
import { conflict, notFound } from '../lib/errors.ts';

async function loadPlayer(db: DB, userId: string, id: string, min: 'viewer' | 'coach' = 'viewer') {
  const p = await db.query.players.findFirst({ where: eq(players.id, id) });
  if (!p) throw notFound('Player not found');
  await requireTeam(db, userId, p.teamId, min);
  return p;
}

async function assertJerseyFree(db: DB, teamId: string, jersey: string, exceptId?: string) {
  const clash = await db.query.players.findFirst({
    where: and(eq(players.teamId, teamId), eq(players.jerseyNumber, jersey), isNull(players.archivedAt)),
  });
  if (clash && clash.id !== exceptId) {
    throw conflict(`#${jersey} is already worn by ${clash.firstName} ${clash.lastName}`, { playerId: clash.id });
  }
}

const isUniqueViolation = (e: unknown) => {
  const err = e as { code?: string; cause?: { code?: string } };
  return err.code === '23505' || err.cause?.code === '23505';
};

export default async function playerRoutes(app: FastifyInstance, { db }: AppDeps) {
  app.get('/teams/:teamId/players', async (req) => {
    const user = requireUser(req);
    const { teamId } = parse(teamParam, req.params);
    const { archived } = parse(z.object({ archived: z.enum(['include', 'only', 'exclude']).default('exclude') }), req.query);
    await requireTeam(db, user.id, teamId);
    const where = archived === 'include' ? eq(players.teamId, teamId)
      : archived === 'only' ? and(eq(players.teamId, teamId), sql`${players.archivedAt} is not null`)
      : and(eq(players.teamId, teamId), isNull(players.archivedAt));
    const rows = await db.select().from(players).where(where)
      .orderBy(sql`case when ${players.jerseyNumber} = '00' then -1 else ${players.jerseyNumber}::int end`, asc(players.lastName));
    return { players: rows };
  });

  app.post('/teams/:teamId/players', async (req, reply) => {
    const user = requireUser(req);
    const { teamId } = parse(teamParam, req.params);
    await requireTeam(db, user.id, teamId, 'coach');
    const body = parse(playerCreateSchema, req.body);
    await assertJerseyFree(db, teamId, body.jerseyNumber);
    try {
      const [player] = await db.insert(players).values({ ...body, teamId }).returning();
      return reply.code(201).send({ player });
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict(`#${body.jerseyNumber} is already taken`);
      throw e;
    }
  });

  app.get('/players/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    return { player: await loadPlayer(db, user.id, id) };
  });

  app.patch('/players/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const p = await loadPlayer(db, user.id, id, 'coach');
    const body = parse(playerUpdateSchema, req.body);
    if (body.jerseyNumber && body.jerseyNumber !== p.jerseyNumber && !p.archivedAt) {
      await assertJerseyFree(db, p.teamId, body.jerseyNumber, p.id);
    }
    try {
      const [player] = await db.update(players).set({ ...body, updatedAt: new Date().toISOString() })
        .where(eq(players.id, id)).returning();
      return { player };
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('That jersey number is already taken');
      throw e;
    }
  });

  app.post('/players/:id/archive', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    await loadPlayer(db, user.id, id, 'coach');
    const [player] = await db.update(players)
      .set({ archivedAt: new Date().toISOString(), active: false, updatedAt: new Date().toISOString() })
      .where(eq(players.id, id)).returning();
    return { player };
  });

  app.post('/players/:id/restore', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const p = await loadPlayer(db, user.id, id, 'coach');
    await assertJerseyFree(db, p.teamId, p.jerseyNumber, p.id);
    const [player] = await db.update(players)
      .set({ archivedAt: null, active: true, updatedAt: new Date().toISOString() })
      .where(eq(players.id, id)).returning();
    return { player };
  });

  /**
   * Permanent deletion is only allowed for players with no game history.
   * Players who appeared in games must be archived so box scores and team
   * totals stay historically consistent.
   */
  app.delete('/players/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    await loadPlayer(db, user.id, id, 'coach');
    const [ev] = await db.select({ n: sql<number>`count(*)::int` }).from(gameEvents).where(eq(gameEvents.playerId, id));
    const [gp] = await db.select({ n: sql<number>`count(*)::int` }).from(gamePlayers).where(eq(gamePlayers.playerId, id));
    if ((ev?.n ?? 0) > 0 || (gp?.n ?? 0) > 0) {
      throw conflict('This player has game history. Archive them instead to keep past box scores accurate.', {
        events: ev?.n ?? 0, games: gp?.n ?? 0,
      });
    }
    await db.delete(players).where(eq(players.id, id));
    return { ok: true };
  });
}
