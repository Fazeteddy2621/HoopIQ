import type { FastifyInstance } from 'fastify';
import { and, desc, eq, gte, lte, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { NOTE_CATEGORIES } from '@hoopiq/shared';
import type { AppDeps } from '../app.ts';
import { notes, players, games } from '../db/schema.ts';
import { parse, teamParam, uuidParam } from '../lib/validate.ts';
import { requireUser, requireTeam } from '../lib/auth.ts';
import { badRequest, conflict, notFound } from '../lib/errors.ts';

const listQuery = z.object({
  q: z.string().trim().max(200).optional(),
  category: z.enum(NOTE_CATEGORIES).optional(),
  playerId: z.uuid().optional(),
  gameId: z.uuid().optional(),
  videoId: z.uuid().optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const patchBody = z.object({
  /** The version the edit was based on: a mismatch means someone else changed the note. */
  version: z.int().min(1),
  body: z.string().trim().min(1).max(5000).optional(),
  category: z.enum(NOTE_CATEGORIES).optional(),
  playerId: z.uuid().nullable().optional(),
  noteDate: z.iso.date().optional(),
});

export default async function noteRoutes(app: FastifyInstance, { db }: AppDeps) {
  /**
   * Search and filter a team's notes. `q` matches whole words with Postgres full-text search
   * (stemmed: "rebounds" finds "rebounding") or any substring, so partial typing works too.
   */
  app.get('/teams/:teamId/notes', async (req) => {
    const user = requireUser(req);
    const { teamId } = parse(teamParam, req.params);
    const f = parse(listQuery, req.query);
    await requireTeam(db, user.id, teamId);
    const where: (SQL | undefined)[] = [eq(notes.teamId, teamId)];
    if (f.q) {
      const like = `%${f.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push(sql`(to_tsvector('english', ${notes.body}) @@ websearch_to_tsquery('english', ${f.q}) or ${notes.body} ilike ${like})`);
    }
    if (f.category) where.push(eq(notes.category, f.category));
    if (f.playerId) where.push(eq(notes.playerId, f.playerId));
    if (f.gameId) where.push(eq(notes.gameId, f.gameId));
    if (f.videoId) where.push(eq(notes.videoId, f.videoId));
    if (f.from) where.push(gte(notes.noteDate, f.from));
    if (f.to) where.push(lte(notes.noteDate, f.to));
    const rows = await db
      .select({
        note: notes,
        player: { firstName: players.firstName, lastName: players.lastName, jerseyNumber: players.jerseyNumber },
        game: { opponent: games.opponent, scheduledAt: games.scheduledAt, homeAway: games.homeAway },
      })
      .from(notes)
      .leftJoin(players, eq(players.id, notes.playerId))
      .leftJoin(games, eq(games.id, notes.gameId))
      .where(and(...where))
      .orderBy(desc(notes.noteDate), desc(notes.createdAt))
      .limit(f.limit + 1)
      .offset(f.offset);
    const more = rows.length > f.limit;
    return {
      notes: rows.slice(0, f.limit).map((r) => ({
        ...r.note,
        player: r.note.playerId ? r.player : null,
        game: r.note.gameId ? r.game : null,
      })),
      more,
    };
  });

  app.patch('/notes/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const body = parse(patchBody, req.body);
    const n = await db.query.notes.findFirst({ where: eq(notes.id, id) });
    if (!n) throw notFound('Note not found');
    await requireTeam(db, user.id, n.teamId, 'coach');
    if (body.playerId) {
      const p = await db.query.players.findFirst({ where: and(eq(players.id, body.playerId), eq(players.teamId, n.teamId)) });
      if (!p) throw badRequest('Player is not on this team');
    }
    const { version, ...patch } = body;
    const [updated] = await db.update(notes)
      .set({ ...patch, version: n.version + 1, updatedAt: new Date().toISOString() })
      .where(and(eq(notes.id, id), eq(notes.version, version)))
      .returning();
    if (!updated) throw conflict('This note was changed on another device. Reload it to see the latest version, then reapply your edit.');
    return { note: updated };
  });

  app.delete('/notes/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    parse(z.object({ confirm: z.literal(true) }), req.body ?? {});
    const n = await db.query.notes.findFirst({ where: eq(notes.id, id) });
    if (!n) throw notFound('Note not found');
    await requireTeam(db, user.id, n.teamId, 'coach');
    await db.delete(notes).where(eq(notes.id, id));
    return { ok: true };
  });
}
