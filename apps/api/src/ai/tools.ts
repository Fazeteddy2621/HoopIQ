import { and, asc, desc, eq, ilike, inArray, isNull, ne, or } from 'drizzle-orm';
import { z } from 'zod';
import { gameEventSchema, gameStats, pct, points, type GameStats, type StatLine } from '@hoopiq/shared';
import type { DB } from '../db/client.ts';
import { games, gameEvents, gamePlayers, players, notes, videos, aiRuns, aiEvents, teams } from '../db/schema.ts';
import { loadSeason } from '../routes/stats.ts';
import type { AgentTool } from './provider.ts';

export const videoLink = (videoId: string, ms: number) => `/hoopiq/videos/${videoId}?t=${Math.max(0, Math.round(ms))}`;
const clock = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;

function line(l: StatLine) {
  return {
    pts: points(l), fgm: l.fg2m + l.fg3m, fga: l.fg2a + l.fg3a, fgPct: pct(l.fg2m + l.fg3m, l.fg2a + l.fg3a),
    fg3m: l.fg3m, fg3a: l.fg3a, fg3Pct: pct(l.fg3m, l.fg3a), ftm: l.ftm, fta: l.fta, ftPct: pct(l.ftm, l.fta),
    oreb: l.oreb, dreb: l.dreb, reb: l.oreb + l.dreb, ast: l.ast, stl: l.stl, blk: l.blk, tov: l.tov, pf: l.pf,
    turnoversByType: Object.fromEntries(Object.entries(l.tovByType).filter(([, n]) => n > 0)),
  };
}

async function names(db: DB, teamId: string) {
  const rows = await db.select().from(players).where(eq(players.teamId, teamId));
  return new Map(rows.map((p) => [p.id, `${p.firstName} ${p.lastName} (#${p.jerseyNumber})`]));
}

/** Stats for one game from the official event log (any status), computed by the shared engine. */
export async function loadGameStats(db: DB, gameId: string): Promise<GameStats | null> {
  const g = await db.query.games.findFirst({ where: eq(games.id, gameId) });
  if (!g) return null;
  const [events, roster] = await Promise.all([
    db.select().from(gameEvents).where(eq(gameEvents.gameId, gameId)),
    db.select().from(gamePlayers).where(eq(gamePlayers.gameId, gameId)),
  ]);
  return gameStats({
    id: g.id, scheduledAt: g.scheduledAt, opponent: g.opponent, homeAway: g.homeAway, location: g.location, status: g.status,
    settings: g.settings, clock: g.clock, events: events.map((e) => gameEventSchema.parse(e)), roster,
  });
}

const MOMENT_TYPES = ['FG2_MADE', 'FG2_MISS', 'FG3_MADE', 'FG3_MISS', 'FT_MADE', 'FT_MISS', 'OREB', 'DREB', 'AST', 'STL', 'BLK', 'TOV', 'PF'] as const;

/**
 * A player's offense and defense from the OFFICIAL record only (tracked live or confirmed from AI),
 * with a video link for every play that has a known position in a recording.
 */
export async function filmBreakdown(db: DB, playerId: string) {
  const p = await db.query.players.findFirst({ where: eq(players.id, playerId) });
  if (!p) return null;
  const evs = await db.select({ e: gameEvents, g: games }).from(gameEvents).innerJoin(games, eq(games.id, gameEvents.gameId))
    .where(and(eq(gameEvents.playerId, playerId), isNull(gameEvents.voidedAt), inArray(gameEvents.type, [...MOMENT_TYPES])))
    .orderBy(asc(games.scheduledAt), asc(gameEvents.period), desc(gameEvents.clockMs));
  const gameIds = [...new Set(evs.map((x) => x.g.id))];
  const vids = gameIds.length ? await db.select().from(videos).where(and(inArray(videos.gameId, gameIds), eq(videos.status, 'ready'))) : [];
  const moments = evs.map(({ e, g }) => {
    let link: string | null = null;
    for (const v of vids.filter((x) => x.gameId === g.id)) {
      const ms = e.videoMs ?? (v.videoStartAt ? Date.parse(e.recordedAt) - Date.parse(v.videoStartAt) : null);
      if (ms !== null && ms >= 0 && (v.durationMs === null || ms <= v.durationMs)) { link = videoLink(v.id, ms); break; }
    }
    return {
      eventId: e.id, type: e.type, turnoverType: e.turnoverType, source: e.source, gameId: g.id, opponent: g.opponent,
      date: g.scheduledAt.slice(0, 10), gameStatus: g.status, period: e.period, clock: clock(e.clockMs), link,
    };
  });
  const of = (...t: string[]) => moments.filter((m) => t.includes(m.type));
  const count = (t: string) => moments.filter((m) => m.type === t).length;
  return {
    player: { id: p.id, name: `${p.firstName} ${p.lastName}`, jerseyNumber: p.jerseyNumber },
    basis: 'Official record only (live-tracked events and AI suggestions a coach confirmed). Unreviewed AI suggestions are excluded.',
    offense: {
      shooting: {
        twoPoint: { made: count('FG2_MADE'), attempts: count('FG2_MADE') + count('FG2_MISS') },
        threePoint: { made: count('FG3_MADE'), attempts: count('FG3_MADE') + count('FG3_MISS') },
        freeThrows: { made: count('FT_MADE'), attempts: count('FT_MADE') + count('FT_MISS') },
      },
      assists: count('AST'), offensiveRebounds: count('OREB'),
      plays: of('FG2_MADE', 'FG3_MADE', 'FG2_MISS', 'FG3_MISS', 'AST', 'OREB'),
    },
    defense: { steals: count('STL'), blocks: count('BLK'), defensiveRebounds: count('DREB'), fouls: count('PF'), plays: of('STL', 'BLK', 'DREB', 'PF') },
    turnovers: { total: count('TOV'), plays: of('TOV') },
    playsWithVideo: moments.filter((m) => m.link).length,
    totalPlays: moments.length,
  };
}

/** Read-only tools over ONE team's data. Every id the model passes is checked against the team. */
export function teamTools(db: DB, teamId: string): AgentTool[] {
  const ownGame = async (id: string) => {
    const g = await db.query.games.findFirst({ where: and(eq(games.id, id), eq(games.teamId, teamId)) });
    if (!g) throw new Error('No game with that id on this team');
    return g;
  };
  const ownPlayer = async (id: string) => {
    const p = await db.query.players.findFirst({ where: and(eq(players.id, id), eq(players.teamId, teamId)) });
    if (!p) throw new Error('No player with that id on this team');
    return p;
  };
  return [
    {
      name: 'list_players',
      description: 'The team roster: player ids, names, jersey numbers, positions.',
      input: z.object({}),
      run: async () => (await db.select().from(players).where(eq(players.teamId, teamId)).orderBy(asc(players.lastName)))
        .map((p) => ({ id: p.id, name: `${p.firstName} ${p.lastName}`, jerseyNumber: p.jerseyNumber, position: p.position, archived: !!p.archivedAt })),
    },
    {
      name: 'list_games',
      description: 'Games of the team, newest first, with status (scheduled/live/final), opponent and, for final games, the score.',
      input: z.object({ limit: z.number().int().min(1).max(50).optional() }),
      run: async (i) => {
        const { limit } = i as { limit?: number };
        const rows = await db.select().from(games).where(eq(games.teamId, teamId)).orderBy(desc(games.scheduledAt)).limit(limit ?? 20);
        const season = await loadSeason(db, teamId);
        return rows.map((g) => {
          const s = season.games.find((x) => x.id === g.id);
          return { id: g.id, date: g.scheduledAt.slice(0, 10), opponent: g.opponent, homeAway: g.homeAway, status: g.status, ourScore: s?.ourScore ?? null, oppScore: s?.oppScore ?? null, result: s?.result ?? null };
        });
      },
    },
    {
      name: 'get_team_season_stats',
      description: 'Official season statistics over FINAL games: record, points for/against, team totals and percentages, scoring by period, and every player\'s season line.',
      input: z.object({}),
      run: async () => {
        const team = await db.query.teams.findFirst({ where: eq(teams.id, teamId) });
        const s = await loadSeason(db, teamId, team?.currentSeasonId ?? undefined);
        const n = await names(db, teamId);
        return {
          finalGames: s.games.length, record: s.record, ppg: s.ppg, oppPpg: s.oppPpg, team: line(s.team.totals),
          unattributed: line(s.unattributed), periods: s.periods,
          players: s.players.map((p) => ({ playerId: p.playerId, name: n.get(p.playerId), games: p.games, perGame: p.perGame, totals: line(p.totals) })),
        };
      },
    },
    {
      name: 'get_player_stats',
      description: 'One player\'s official season line and game-by-game log (FINAL games only).',
      input: z.object({ player_id: z.string().uuid() }),
      run: async (i) => {
        const p = await ownPlayer((i as { player_id: string }).player_id);
        const team = await db.query.teams.findFirst({ where: eq(teams.id, teamId) });
        const s = await loadSeason(db, teamId, team?.currentSeasonId ?? undefined);
        const ps = s.players.find((x) => x.playerId === p.id);
        if (!ps) return { player: `${p.firstName} ${p.lastName}`, games: 0, note: 'No final games played this season.' };
        return {
          player: `${p.firstName} ${p.lastName} (#${p.jerseyNumber})`, games: ps.games, perGame: ps.perGame, totals: line(ps.totals),
          gameLog: ps.gameLog.map((g) => ({ gameId: g.gameId, date: g.scheduledAt.slice(0, 10), opponent: g.opponent, result: g.result, score: `${g.ourScore}-${g.oppScore}`, line: line(g.line), minutes: Math.round(g.minutesMs / 60000) })),
        };
      },
    },
    {
      name: 'get_game_box_score',
      description: 'Official box score of one game from its event log (live games are partial).',
      input: z.object({ game_id: z.string().uuid() }),
      run: async (i) => {
        const g = await ownGame((i as { game_id: string }).game_id);
        const s = (await loadGameStats(db, g.id))!;
        const n = await names(db, teamId);
        return {
          opponent: g.opponent, date: g.scheduledAt.slice(0, 10), status: g.status, score: `${s.ourScore}-${s.oppScore}`, result: s.result,
          team: line(s.team), unattributed: line(s.unattributed), periods: s.periods,
          players: s.players.filter((p) => p.played).map((p) => ({ playerId: p.playerId, name: n.get(p.playerId), line: line(p.line), minutes: Math.round(p.minutesMs / 60000) })),
        };
      },
    },
    {
      name: 'search_notes',
      description: 'Coach notes, optionally filtered by text, player or game. Notes on a video include a timestamp link.',
      input: z.object({ query: z.string().max(100).optional(), player_id: z.string().uuid().optional(), game_id: z.string().uuid().optional(), limit: z.number().int().min(1).max(50).optional() }),
      run: async (i) => {
        const q = i as { query?: string; player_id?: string; game_id?: string; limit?: number };
        const rows = await db.select().from(notes).where(and(eq(notes.teamId, teamId),
          q.query ? ilike(notes.body, `%${q.query.replace(/[%_\\]/g, '\\$&')}%`) : undefined,
          q.player_id ? eq(notes.playerId, q.player_id) : undefined, q.game_id ? eq(notes.gameId, q.game_id) : undefined,
        )).orderBy(desc(notes.noteDate)).limit(q.limit ?? 20);
        const n = await names(db, teamId);
        return rows.map((r) => ({
          date: r.noteDate, category: r.category, body: r.body, player: r.playerId ? n.get(r.playerId) : null, gameId: r.gameId,
          link: r.videoId && r.videoMs !== null ? videoLink(r.videoId, r.videoMs) : null,
        }));
      },
    },
    {
      name: 'get_video_analysis_status',
      description: 'Which game videos exist and EXACTLY which parts have been analysed by AI (and whether analysis failed). Check this before saying anything about footage.',
      input: z.object({}),
      run: async () => {
        const vids = await db.select().from(videos).where(eq(videos.teamId, teamId)).orderBy(desc(videos.createdAt));
        const runs = vids.length ? await db.select().from(aiRuns).where(inArray(aiRuns.videoId, vids.map((v) => v.id))) : [];
        return vids.map((v) => ({
          videoId: v.id, title: v.title, gameId: v.gameId, processing: v.status, durationMinutes: v.durationMs ? Math.round(v.durationMs / 600) / 100 : null,
          aiAnalysis: runs.filter((r) => r.videoId === v.id).map((r) => ({
            status: r.status, range: `${clock(r.startMs)}-${clock(r.endMs)}`, analysedUpTo: clock(r.doneMs), error: r.error,
          })),
        }));
      },
    },
    {
      name: 'get_ai_events',
      description: 'Events the AI detected in game video, each with its review status: "confirmed" (in the official stats), "suggested" (NOT verified, never counted) or "rejected" (wrong). Each has a video link.',
      input: z.object({
        video_id: z.string().uuid().optional(), player_id: z.string().uuid().optional(),
        status: z.enum(['suggested', 'confirmed', 'rejected']).optional(), type: z.string().max(20).optional(), limit: z.number().int().min(1).max(100).optional(),
      }),
      run: async (i) => {
        const q = i as { video_id?: string; player_id?: string; status?: 'suggested' | 'confirmed' | 'rejected'; type?: string; limit?: number };
        const rows = await db.select().from(aiEvents).where(and(eq(aiEvents.teamId, teamId),
          q.video_id ? eq(aiEvents.videoId, q.video_id) : undefined, q.status ? eq(aiEvents.status, q.status) : undefined,
          q.type ? eq(aiEvents.type, q.type as typeof aiEvents.$inferSelect.type) : undefined,
          q.player_id ? or(eq(aiEvents.confirmedPlayerId, q.player_id), and(eq(aiEvents.status, 'suggested'), eq(aiEvents.suggestedPlayerId, q.player_id))) : undefined,
          q.status !== 'rejected' ? ne(aiEvents.status, 'rejected') : undefined,
        )).orderBy(asc(aiEvents.videoId), asc(aiEvents.videoMs)).limit(q.limit ?? 50);
        const n = await names(db, teamId);
        return rows.map((e) => ({
          status: e.status, type: e.confirmedType ?? e.type, team: e.team, at: clock(e.videoMs), link: videoLink(e.videoId, e.videoMs),
          player: e.confirmedPlayerId ? n.get(e.confirmedPlayerId) : e.suggestedPlayerId ? `${n.get(e.suggestedPlayerId)} (suggested, unverified)` : null,
          identity: e.identity, aiConfidence: e.confidence, description: e.description,
        }));
      },
    },
    {
      name: 'get_film_breakdown',
      description: 'A player\'s offense, defense and turnovers from the official record with a video link for each play that is on video.',
      input: z.object({ player_id: z.string().uuid() }),
      run: async (i) => { const p = await ownPlayer((i as { player_id: string }).player_id); return filmBreakdown(db, p.id); },
    },
  ];
}

export const CHAT_SYSTEM = `You are HoopIQ, an assistant for a basketball coach. You answer questions about the coach's own team using ONLY the data returned by your tools: official statistics, games, notes, video processing status, and AI video detections.

Grounding rules:
- Never invent numbers, plays, players or footage. If the tools don't contain it, say you don't have that information.
- Official statistics come only from the box score tools. AI detections with status "suggested" are unverified: you may mention them, clearly labelled as unverified, but never count them in any statistic. Ignore "rejected" ones unless asked.
- Before talking about footage, call get_video_analysis_status. If a video (or part of it) was not analysed, say so; never imply footage was watched or analysed when it was not. You cannot see the video yourself.
- When you refer to a specific play, cite it with the exact link a tool returned, as a markdown link, e.g. [Q2 3:14 steal](/hoopiq/videos/...?t=...). Never construct or modify links.
- Percentages: always from total makes and attempts, never an average of game percentages.
- Identify players by name and jersey number from the tools. Never describe faces or appearance.
- Be concise and practical for a coach. Use short paragraphs or bullet lists.`;

export const REPORT_SYSTEM = `${CHAT_SYSTEM}

You are now writing a written coaching report rather than chatting. Gather the data with the tools first. Structure: a one-paragraph summary, then "Offense", "Defense", "Turnovers", "What to work on", each with specific evidence (numbers from the tools, and timestamp links to plays when they exist). State the basis of the numbers (how many final games) and anything that is missing (for example, no analysed video).`;

/** Keep only links that appeared in tool output; anything else becomes plain text. */
export function groundLinks(text: string, toolOutputs: string[]) {
  const allowed = new Set<string>();
  for (const o of toolOutputs) for (const m of o.matchAll(/\/hoopiq\/videos\/[0-9a-f-]{36}\?t=\d+/g)) allowed.add(m[0]);
  const citations: { href: string; label: string }[] = [];
  const out = text.replace(/\[([^\]]{1,200})\]\(([^)\s]{1,300})\)/g, (_all, label: string, href: string) => {
    if (allowed.has(href)) {
      if (!citations.some((c) => c.href === href)) citations.push({ href, label });
      return `[${label}](${href})`;
    }
    return label;
  });
  return { text: out, citations };
}
