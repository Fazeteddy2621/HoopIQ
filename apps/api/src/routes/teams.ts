import type { FastifyInstance } from 'fastify';
import { and, asc, eq, sql } from 'drizzle-orm';
import { teamCreateSchema, teamUpdateSchema, seasonCreateSchema, gameSettingsSchema } from '@hoopiq/shared';
import type { AppDeps } from '../app.ts';
import { teams, teamMembers, seasons } from '../db/schema.ts';
import { parse, teamParam } from '../lib/validate.ts';
import { requireUser, requireTeam } from '../lib/auth.ts';
import { conflict } from '../lib/errors.ts';
import { z } from 'zod';

export default async function teamRoutes(app: FastifyInstance, { db }: AppDeps) {
  app.get('/teams', async (req) => {
    const user = requireUser(req);
    const rows = await db
      .select({ team: teams, role: teamMembers.role })
      .from(teamMembers)
      .innerJoin(teams, eq(teams.id, teamMembers.teamId))
      .where(eq(teamMembers.userId, user.id))
      .orderBy(asc(teams.name));
    return { teams: rows.map((r) => ({ ...r.team, role: r.role })) };
  });

  app.post('/teams', async (req, reply) => {
    const user = requireUser(req);
    const body = parse(teamCreateSchema, req.body);
    const team = await db.transaction(async (tx) => {
      const [t] = await tx.insert(teams).values({
        name: body.name, shortName: body.shortName ?? null, info: body.info ?? null,
        primaryColor: body.primaryColor ?? null, settings: gameSettingsSchema.parse(body.settings ?? {}),
      }).returning();
      const [s] = await tx.insert(seasons).values({ teamId: t!.id, name: body.seasonName }).returning();
      await tx.insert(teamMembers).values({ teamId: t!.id, userId: user.id, role: 'owner' });
      const [updated] = await tx.update(teams).set({ currentSeasonId: s!.id }).where(eq(teams.id, t!.id)).returning();
      return updated!;
    });
    return reply.code(201).send({ team: { ...team, role: 'owner' } });
  });

  app.get('/teams/:teamId', async (req) => {
    const user = requireUser(req);
    const { teamId } = parse(teamParam, req.params);
    const role = await requireTeam(db, user.id, teamId);
    const team = await db.query.teams.findFirst({ where: eq(teams.id, teamId) });
    const seasonRows = await db.select().from(seasons).where(eq(seasons.teamId, teamId)).orderBy(asc(seasons.createdAt));
    return { team: { ...team!, role }, seasons: seasonRows };
  });

  app.patch('/teams/:teamId', async (req) => {
    const user = requireUser(req);
    const { teamId } = parse(teamParam, req.params);
    await requireTeam(db, user.id, teamId, 'coach');
    const body = parse(teamUpdateSchema, req.body);
    const patch: Partial<typeof teams.$inferInsert> = { updatedAt: sql`now()` as unknown as string };
    if (body.name !== undefined) patch.name = body.name;
    if (body.shortName !== undefined) patch.shortName = body.shortName;
    if (body.info !== undefined) patch.info = body.info;
    if (body.primaryColor !== undefined) patch.primaryColor = body.primaryColor;
    if (body.settings !== undefined) patch.settings = gameSettingsSchema.parse(body.settings);
    const [team] = await db.update(teams).set(patch).where(eq(teams.id, teamId)).returning();
    return { team };
  });

  app.post('/teams/:teamId/seasons', async (req, reply) => {
    const user = requireUser(req);
    const { teamId } = parse(teamParam, req.params);
    await requireTeam(db, user.id, teamId, 'coach');
    const body = parse(seasonCreateSchema, req.body);
    const dup = await db.query.seasons.findFirst({ where: and(eq(seasons.teamId, teamId), eq(seasons.name, body.name)) });
    if (dup) throw conflict('A season with this name already exists');
    const [season] = await db.insert(seasons).values({
      teamId, name: body.name, startDate: body.startDate ?? null, endDate: body.endDate ?? null,
    }).returning();
    if (body.makeCurrent) await db.update(teams).set({ currentSeasonId: season!.id }).where(eq(teams.id, teamId));
    return reply.code(201).send({ season });
  });

  app.put('/teams/:teamId/current-season', async (req) => {
    const user = requireUser(req);
    const { teamId } = parse(teamParam, req.params);
    await requireTeam(db, user.id, teamId, 'coach');
    const { seasonId } = parse(z.object({ seasonId: z.uuid() }), req.body);
    const s = await db.query.seasons.findFirst({ where: and(eq(seasons.id, seasonId), eq(seasons.teamId, teamId)) });
    if (!s) throw conflict('Season does not belong to this team');
    await db.update(teams).set({ currentSeasonId: seasonId }).where(eq(teams.id, teamId));
    return { ok: true };
  });
}
