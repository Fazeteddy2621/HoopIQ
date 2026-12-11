import type { GameEvent } from './events.ts';
import type { GameSettings } from './schemas.ts';
import type { ClockState } from './clock.ts';
import { initialClock, periodConfig } from './clock.ts';
import { deriveLiveState } from './live.ts';
import { emptyLine, points, seasonLine, sumLines, reb, type SeasonLine, type StatLine } from './stats.ts';

/**
 * Season aggregation. Everything is derived from the event log with the same
 * functions the live tracker uses, and is JSON-serialisable (no Maps) so the
 * API can send it as-is.
 *
 * Rules:
 * - Season statistics include FINAL games only. Live / scheduled games are listed but never counted.
 * - A player is credited with a game played (GP) when they were on that game's roster AND
 *   either logged playing time or recorded any statistic. Dressed-but-did-not-play is not a GP.
 * - Percentages are computed from summed makes/attempts (see `seasonLine`), never averaged.
 * - Team points per game use the official score (which includes manual score corrections);
 *   shot-based points are also available on the team line.
 */

export type GameResult = 'W' | 'L' | 'T';

export interface GameInput {
  id: string;
  scheduledAt: string;
  opponent: string;
  homeAway: 'home' | 'away' | 'neutral';
  location: string | null;
  status: 'scheduled' | 'live' | 'final';
  settings: GameSettings;
  clock: ClockState | null;
  events: readonly GameEvent[];
  roster: readonly { playerId: string; starter: boolean; jerseyNumber: string; minutesOverrideMs: number | null }[];
}

export interface PlayerGameLine {
  playerId: string;
  starter: boolean;
  jerseyNumber: string;
  line: StatLine;
  minutesMs: number;
  played: boolean;
}

export interface GameStats {
  id: string;
  scheduledAt: string;
  opponent: string;
  homeAway: GameInput['homeAway'];
  location: string | null;
  status: GameInput['status'];
  ourScore: number;
  oppScore: number;
  result: GameResult | null;
  team: StatLine;
  unattributed: StatLine;
  /** Points per period (us = shot points; manual score corrections are not attributed to a period). */
  periods: { period: number; us: number; opp: number }[];
  players: PlayerGameLine[];
  /** Number of incomplete-substitution warnings (minutes may be understated). */
  minutesWarnings: number;
}

export function hasAnyStat(l: StatLine): boolean {
  return l.fg2a + l.fg3a + l.fta + l.oreb + l.dreb + l.ast + l.stl + l.blk + l.tov + l.pf > 0;
}

export function resultOf(ourScore: number, oppScore: number): GameResult {
  return ourScore > oppScore ? 'W' : ourScore < oppScore ? 'L' : 'T';
}

/** Box score, minutes and period scoring of one game. */
export function gameStats(g: GameInput): GameStats {
  const cfg = periodConfig(g.settings);
  const clock = g.clock ?? initialClock(cfg, 0);
  const overrides = new Map(g.roster.map((r) => [r.playerId, r.minutesOverrideMs]));
  // A stopped clock is evaluated where it stands; a running one at its anchor (server never "ticks" it).
  const live = deriveLiveState(g.events, g.settings, { ...clock, running: false }, overrides, 0);
  const box = live.box;
  const periodNums = new Set<number>([...box.byPeriod.keys(), ...box.oppByPeriod.keys()]);
  for (let p = 1; p <= g.settings.periods; p++) periodNums.add(p);
  const periods = [...periodNums].sort((a, b) => a - b).map((period) => ({
    period,
    us: points(box.byPeriod.get(period) ?? emptyLine()),
    opp: box.oppByPeriod.get(period) ?? 0,
  }));
  const players: PlayerGameLine[] = g.roster.map((r) => {
    const line = box.players.get(r.playerId) ?? emptyLine();
    const minutesMs = live.minutes.minutesMs.get(r.playerId) ?? 0;
    return { playerId: r.playerId, starter: r.starter, jerseyNumber: r.jerseyNumber, line, minutesMs, played: minutesMs > 0 || hasAnyStat(line) };
  });
  return {
    id: g.id, scheduledAt: g.scheduledAt, opponent: g.opponent, homeAway: g.homeAway, location: g.location, status: g.status,
    ourScore: box.ourScore, oppScore: box.oppScore,
    result: g.status === 'final' ? resultOf(box.ourScore, box.oppScore) : null,
    team: box.team, unattributed: box.unattributed, periods, players, minutesWarnings: live.minutes.warnings.length,
  };
}

export interface GameLogEntry {
  gameId: string;
  scheduledAt: string;
  opponent: string;
  homeAway: GameInput['homeAway'];
  result: GameResult;
  ourScore: number;
  oppScore: number;
  starter: boolean;
  line: StatLine;
  minutesMs: number;
}

export interface PlayerSeason extends SeasonLine {
  playerId: string;
  starts: number;
  /** Final games this player played in, oldest first. */
  gameLog: GameLogEntry[];
}

export interface TeamSeason {
  /** Final games counted, oldest first. */
  games: GameStats[];
  record: { w: number; l: number; t: number };
  /** Ties count as half a win. null with no final games. */
  winPct: number | null;
  pointsFor: number;
  pointsAgainst: number;
  ppg: number | null;
  oppPpg: number | null;
  /** Team counting stats over the season (games = final games). */
  team: SeasonLine;
  unattributed: StatLine;
  /** Scoring by period across the season. `games` = how many games had that period (OT is not in every game). */
  periods: { period: number; us: number; opp: number; games: number }[];
  players: PlayerSeason[];
}

/** Aggregate a season from per-game stats. Non-final games are ignored. */
export function seasonStats(all: readonly GameStats[]): TeamSeason {
  const games = all.filter((g) => g.status === 'final').sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  const record = { w: 0, l: 0, t: 0 };
  let pointsFor = 0;
  let pointsAgainst = 0;
  const periodMap = new Map<number, { us: number; opp: number; games: number }>();
  const playerGames = new Map<string, GameLogEntry[]>();

  for (const g of games) {
    const r = resultOf(g.ourScore, g.oppScore);
    if (r === 'W') record.w++; else if (r === 'L') record.l++; else record.t++;
    pointsFor += g.ourScore;
    pointsAgainst += g.oppScore;
    for (const p of g.periods) {
      // Only count periods that were actually played: regulation always, overtime when it has scoring.
      const cur = periodMap.get(p.period) ?? { us: 0, opp: 0, games: 0 };
      cur.us += p.us; cur.opp += p.opp; cur.games++;
      periodMap.set(p.period, cur);
    }
    for (const pl of g.players) {
      if (!pl.played) continue;
      const log = playerGames.get(pl.playerId) ?? [];
      log.push({
        gameId: g.id, scheduledAt: g.scheduledAt, opponent: g.opponent, homeAway: g.homeAway, result: r,
        ourScore: g.ourScore, oppScore: g.oppScore, starter: pl.starter, line: pl.line, minutesMs: pl.minutesMs,
      });
      playerGames.set(pl.playerId, log);
    }
  }

  const n = games.length;
  const players: PlayerSeason[] = [...playerGames].map(([playerId, gameLog]) => ({
    playerId,
    starts: gameLog.filter((e) => e.starter).length,
    gameLog,
    ...seasonLine(gameLog.map((e) => ({ line: e.line, minutesMs: e.minutesMs }))),
  }));

  return {
    games,
    record,
    winPct: n ? (record.w + record.t * 0.5) / n : null,
    pointsFor,
    pointsAgainst,
    ppg: n ? pointsFor / n : null,
    oppPpg: n ? pointsAgainst / n : null,
    team: seasonLine(games.map((g) => ({ line: g.team, minutesMs: 0 }))),
    unattributed: sumLines(games.map((g) => g.unattributed)),
    periods: [...periodMap].sort((a, b) => a[0] - b[0]).map(([period, v]) => ({ period, ...v })),
    players,
  };
}

/** An empty season line for a player with no games played. */
export function emptyPlayerSeason(playerId: string): PlayerSeason {
  return { playerId, starts: 0, gameLog: [], ...seasonLine([]) };
}

/** Sortable leaderboard metrics. Percentages require a minimum number of attempts to be ranked. */
export const LEADERBOARD_METRICS = ['pts', 'reb', 'ast', 'stl', 'blk', 'tov', 'fgPct', 'fg3Pct', 'ftPct', 'min'] as const;
export type LeaderboardMetric = (typeof LEADERBOARD_METRICS)[number];

export function metricValue(p: SeasonLine, m: LeaderboardMetric, mode: 'total' | 'perGame'): number | null {
  const t = p.totals;
  switch (m) {
    case 'pts': return mode === 'total' ? points(t) : p.perGame.pts;
    case 'reb': return mode === 'total' ? reb(t) : p.perGame.reb;
    case 'ast': return mode === 'total' ? t.ast : p.perGame.ast;
    case 'stl': return mode === 'total' ? t.stl : p.perGame.stl;
    case 'blk': return mode === 'total' ? t.blk : p.perGame.blk;
    case 'tov': return mode === 'total' ? t.tov : p.perGame.tov;
    case 'min': return mode === 'total' ? p.minutesMs / 60000 : p.perGame.min;
    case 'fgPct': return p.fgPct;
    case 'fg3Pct': return p.fg3Pct;
    case 'ftPct': return p.ftPct;
  }
}

/** Attempts behind a percentage metric (sample size), or null for counting stats. */
export function metricAttempts(p: SeasonLine, m: LeaderboardMetric): number | null {
  const t = p.totals;
  if (m === 'fgPct') return t.fg2a + t.fg3a;
  if (m === 'fg3Pct') return t.fg3a;
  if (m === 'ftPct') return t.fta;
  return null;
}

/**
 * Sort players by a metric, highest first (turnovers too: the leaderboard shows who has the most).
 * Players with no attempts for a percentage metric sort last.
 */
export function rankBy<T extends SeasonLine>(rows: readonly T[], m: LeaderboardMetric, mode: 'total' | 'perGame'): T[] {
  return [...rows].sort((a, b) => {
    const va = metricValue(a, m, mode);
    const vb = metricValue(b, m, mode);
    if (va === null && vb === null) return 0;
    if (va === null) return 1;
    if (vb === null) return -1;
    return vb - va;
  });
}
