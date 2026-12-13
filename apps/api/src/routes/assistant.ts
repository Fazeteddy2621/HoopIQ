import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { AppDeps } from '../app.ts';
import { aiConversations, aiMessages, aiReports, players, games, teams } from '../db/schema.ts';
import { parse, teamParam, uuidParam } from '../lib/validate.ts';
import { requireUser, requireTeam } from '../lib/auth.ts';
import { HttpError, badRequest, notFound } from '../lib/errors.ts';
import { AiProviderError, AiUnavailableError, type AiProvider, type HistoryTurn } from '../ai/provider.ts';
import { teamTools, CHAT_SYSTEM, REPORT_SYSTEM, groundLinks, filmBreakdown } from '../ai/tools.ts';
import { aiUnavailable } from './ai.ts';

export interface AssistantDeps extends AppDeps { ai: AiProvider }

const messageBody = z.object({ message: z.string().trim().min(1).max(4000) });
const reportBody = z.object({
  kind: z.enum(['player', 'team', 'game']),
  playerId: z.uuid().optional(),
  gameId: z.uuid().optional(),
});

export default async function assistantRoutes(app: FastifyInstance, { db, ai }: AssistantDeps) {
  /** Deterministic film breakdown (no AI involved): available whether or not AI is configured. */
  app.get('/players/:id/film', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const p = await db.query.players.findFirst({ where: eq(players.id, id) });
    if (!p) throw notFound('Player not found');
    await requireTeam(db, user.id, p.teamId);
    return filmBreakdown(db, id);
  });

  async function conversationFor(userId: string, id: string) {
    const c = await db.query.aiConversations.findFirst({ where: eq(aiConversations.id, id) });
    // Conversations are private to the person who had them.
    if (!c || c.userId !== userId) throw notFound('Conversation not found');
    await requireTeam(db, userId, c.teamId);
    return c;
  }

  async function messagesOf(conversationId: string) {
    const rows = await db.select().from(aiMessages).where(eq(aiMessages.conversationId, conversationId)).orderBy(asc(aiMessages.createdAt));
    return rows.map(({ transcript, ...m }) => m);
  }

  /** One chat turn. A failure is stored and shown as a failed answer — never replaced by made-up text. */
  async function turn(conversationId: string, teamId: string, message: string) {
    const team = (await db.query.teams.findFirst({ where: eq(teams.id, teamId) }))!;
    const prior = await db.select().from(aiMessages).where(eq(aiMessages.conversationId, conversationId)).orderBy(asc(aiMessages.createdAt));
    // Replay earlier successful turns exactly as the API returned them (append-only history).
    const history: HistoryTurn[] = [];
    prior.forEach((m, i) => {
      const q = prior[i - 1];
      if (m.role === 'assistant' && m.status === 'complete' && q?.role === 'user') {
        history.push({ provider: m.provider, transcript: m.transcript, question: q.content, answer: m.content });
      }
    });
    await db.insert(aiMessages).values({ conversationId, role: 'user', content: message, transcript: [] });
    const userText = `[Team: ${team.name}. Today: ${new Date().toISOString().slice(0, 10)}]\n${message}`;
    try {
      const r = await ai.runAgent({ system: CHAT_SYSTEM, history, userText, tools: teamTools(db, teamId) });
      const { text, citations } = groundLinks(r.text, r.toolOutputs);
      await db.insert(aiMessages).values({
        conversationId, role: 'assistant', content: text || '(No answer was returned.)', transcript: r.transcript,
        citations, toolsUsed: [...new Set(r.toolsUsed)], usage: r.usage, model: r.model, provider: ai.name,
      });
    } catch (e) {
      if (e instanceof AiUnavailableError) throw aiUnavailable();
      if (!(e instanceof AiProviderError)) app.log.error({ err: e }, 'AI chat failed');
      const msg = e instanceof AiProviderError ? e.message : 'The AI request failed unexpectedly.';
      await db.insert(aiMessages).values({ conversationId, role: 'assistant', content: '', transcript: [], status: 'error', error: msg });
    }
    await db.update(aiConversations).set({ updatedAt: new Date().toISOString() }).where(eq(aiConversations.id, conversationId));
  }

  app.get('/teams/:teamId/ai/conversations', async (req) => {
    const user = requireUser(req);
    const { teamId } = parse(teamParam, req.params);
    await requireTeam(db, user.id, teamId);
    return {
      conversations: await db.select().from(aiConversations)
        .where(and(eq(aiConversations.teamId, teamId), eq(aiConversations.userId, user.id))).orderBy(desc(aiConversations.updatedAt)),
    };
  });

  app.post('/teams/:teamId/ai/conversations', async (req, reply) => {
    const user = requireUser(req);
    const { teamId } = parse(teamParam, req.params);
    const { message } = parse(messageBody, req.body);
    await requireTeam(db, user.id, teamId);
    if (!ai.configured) throw aiUnavailable();
    const [c] = await db.insert(aiConversations).values({ teamId, userId: user.id, title: message.slice(0, 80) }).returning();
    await turn(c!.id, teamId, message);
    return reply.code(201).send({ conversation: c, messages: await messagesOf(c!.id) });
  });

  app.get('/ai/conversations/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const c = await conversationFor(user.id, id);
    return { conversation: c, messages: await messagesOf(id) };
  });

  app.post('/ai/conversations/:id/messages', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const { message } = parse(messageBody, req.body);
    const c = await conversationFor(user.id, id);
    if (!ai.configured) throw aiUnavailable();
    await turn(id, c.teamId, message);
    return { conversation: c, messages: await messagesOf(id) };
  });

  app.delete('/ai/conversations/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    await conversationFor(user.id, id);
    await db.delete(aiConversations).where(eq(aiConversations.id, id));
    return { deleted: true };
  });

  // ── Reports ──

  app.get('/teams/:teamId/ai/reports', async (req) => {
    const user = requireUser(req);
    const { teamId } = parse(teamParam, req.params);
    await requireTeam(db, user.id, teamId);
    const rows = await db.select().from(aiReports).where(eq(aiReports.teamId, teamId)).orderBy(desc(aiReports.createdAt));
    return { reports: rows };
  });

  app.post('/teams/:teamId/ai/reports', async (req, reply) => {
    const user = requireUser(req);
    const { teamId } = parse(teamParam, req.params);
    const b = parse(reportBody, req.body);
    await requireTeam(db, user.id, teamId, 'coach');
    if (!ai.configured) throw aiUnavailable();
    const team = (await db.query.teams.findFirst({ where: eq(teams.id, teamId) }))!;
    let title: string;
    let ask: string;
    if (b.kind === 'player') {
      const p = b.playerId ? await db.query.players.findFirst({ where: and(eq(players.id, b.playerId), eq(players.teamId, teamId)) }) : null;
      if (!p) throw badRequest('Choose a player on this team');
      title = `Player report — ${p.firstName} ${p.lastName}`;
      ask = `Write a player development report for ${p.firstName} ${p.lastName} (#${p.jerseyNumber}, player_id ${p.id}).`;
    } else if (b.kind === 'game') {
      const g = b.gameId ? await db.query.games.findFirst({ where: and(eq(games.id, b.gameId), eq(games.teamId, teamId)) }) : null;
      if (!g) throw badRequest('Choose a game of this team');
      title = `Game report — vs ${g.opponent} (${g.scheduledAt.slice(0, 10)})`;
      ask = `Write a game report for the game against ${g.opponent} on ${g.scheduledAt.slice(0, 10)} (game_id ${g.id}).`;
    } else {
      title = `Team report — ${team.name}`;
      ask = `Write a team report for ${team.name} for the current season.`;
    }
    try {
      const r = await ai.runAgent({ system: REPORT_SYSTEM, history: [], userText: `[Today: ${new Date().toISOString().slice(0, 10)}]\n${ask}`, tools: teamTools(db, teamId), maxTurns: 12 });
      const { text, citations } = groundLinks(r.text, r.toolOutputs);
      if (!text) throw new AiProviderError('The AI returned an empty report.', true);
      const [report] = await db.insert(aiReports).values({
        teamId, playerId: b.kind === 'player' ? b.playerId! : null, gameId: b.kind === 'game' ? b.gameId! : null, kind: b.kind, title, body: text,
        citations, toolsUsed: [...new Set(r.toolsUsed)], model: r.model, usage: r.usage, createdBy: user.id,
      }).returning();
      return reply.code(201).send({ report });
    } catch (e) {
      if (e instanceof AiUnavailableError) throw aiUnavailable();
      if (e instanceof AiProviderError) throw new HttpError(502, e.message, 'ai_error', { retryable: e.retryable });
      throw e;
    }
  });

  app.get('/ai/reports/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const r = await db.query.aiReports.findFirst({ where: eq(aiReports.id, id) });
    if (!r) throw notFound('Report not found');
    await requireTeam(db, user.id, r.teamId).catch(() => { throw notFound('Report not found'); });
    return { report: r };
  });

  app.delete('/ai/reports/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(uuidParam, req.params);
    const r = await db.query.aiReports.findFirst({ where: eq(aiReports.id, id) });
    if (!r) throw notFound('Report not found');
    await requireTeam(db, user.id, r.teamId, 'coach').catch((e) => { if (e instanceof HttpError && e.status === 404) throw notFound('Report not found'); throw e; });
    await db.delete(aiReports).where(eq(aiReports.id, id));
    return { deleted: true };
  });
}
