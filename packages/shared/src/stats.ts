import type { GameEvent, StatEventType, TurnoverType } from './events.ts';
import { TURNOVER_TYPES } from './events.ts';

/** Raw counting stats. Percentages and points are always derived, never stored. */
export interface StatLine {
  fg2m: number;
  fg2a: number;
  fg3m: number;
  fg3a: number;
  ftm: number;
  fta: number;
  oreb: number;
  dreb: number;
  ast: number;
  stl: number;
  blk: number;
  tov: number;
  pf: number;
  tovByType: Record<TurnoverType, number>;
}

export function emptyLine(): StatLine {
  return {
    fg2m: 0, fg2a: 0, fg3m: 0, fg3a: 0, ftm: 0, fta: 0,
    oreb: 0, dreb: 0, ast: 0, stl: 0, blk: 0, tov: 0, pf: 0,
    tovByType: Object.fromEntries(TURNOVER_TYPES.map((t) => [t, 0])) as Record<TurnoverType, number>,
  };
}

/** Points = (2PM × 2) + (3PM × 3) + FTM */
export function points(l: Pick<StatLine, 'fg2m' | 'fg3m' | 'ftm'>): number {
  return l.fg2m * 2 + l.fg3m * 3 + l.ftm;
}
export const fgm = (l: Pick<StatLine, 'fg2m' | 'fg3m'>) => l.fg2m + l.fg3m;
export const fga = (l: Pick<StatLine, 'fg2a' | 'fg3a'>) => l.fg2a + l.fg3a;
export const reb = (l: Pick<StatLine, 'oreb' | 'dreb'>) => l.oreb + l.dreb;

/** Safe percentage: null when there are no attempts (displayed as "—", never 0%). */
export function pct(made: number, att: number): number | null {
  return att > 0 ? made / att : null;
}
export const fgPct = (l: StatLine) => pct(fgm(l), fga(l));
export const fg3Pct = (l: StatLine) => pct(l.fg3m, l.fg3a);
export const ftPct = (l: StatLine) => pct(l.ftm, l.fta);

export function formatPct(p: number | null, digits = 1): string {
  return p === null ? '—' : `${(p * 100).toFixed(digits)}%`;
}

/** Apply a single (non-voided) stat event to a line. */
function apply(line: StatLine, type: StatEventType, tovType: TurnoverType | null): void {
  switch (type) {
    case 'FG2_MADE': line.fg2m++; line.fg2a++; break;
    case 'FG2_MISS': line.fg2a++; break;
    case 'FG3_MADE': line.fg3m++; line.fg3a++; break;
    case 'FG3_MISS': line.fg3a++; break;
    case 'FT_MADE': line.ftm++; line.fta++; break;
    case 'FT_MISS': line.fta++; break;
    case 'OREB': line.oreb++; break;
    case 'DREB': line.dreb++; break;
    case 'AST': line.ast++; break;
    case 'STL': line.stl++; break;
    case 'BLK': line.blk++; break;
    case 'TOV': line.tov++; line.tovByType[tovType ?? 'unknown']++; break;
    case 'PF': line.pf++; break;
  }
}

export function addLines(a: StatLine, b: StatLine): StatLine {
  const out = emptyLine();
  for (const k of ['fg2m', 'fg2a', 'fg3m', 'fg3a', 'ftm', 'fta', 'oreb', 'dreb', 'ast', 'stl', 'blk', 'tov', 'pf'] as const) {
    out[k] = a[k] + b[k];
  }
  for (const t of TURNOVER_TYPES) out.tovByType[t] = a.tovByType[t] + b.tovByType[t];
  return out;
}

export interface BoxScore {
  /** Per-player lines keyed by player id. */
  players: Map<string, StatLine>;
  /** Stats recorded for the team without a player (e.g. team turnover, unknown rebounder). */
  unattributed: StatLine;
  /** players + unattributed. Each event is counted exactly once. */
  team: StatLine;
  /** Per-period team lines (for quarter breakdowns). */
  byPeriod: Map<number, StatLine>;
  /** Sum of manual score corrections for our team. */
  usAdjust: number;
  ourScore: number;
  oppScore: number;
  oppByPeriod: Map<number, number>;
}

/** Active events only, de-duplicated by id (defensive: a replayed event never counts twice). */
export function activeEvents(events: readonly GameEvent[]): GameEvent[] {
  const seen = new Set<string>();
  const out: GameEvent[] = [];
  for (const e of events) {
    if (e.voidedAt || seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
  }
  return out;
}

export function computeBoxScore(events: readonly GameEvent[]): BoxScore {
  const players = new Map<string, StatLine>();
  const unattributed = emptyLine();
  const byPeriod = new Map<number, StatLine>();
  const oppByPeriod = new Map<number, number>();
  let usAdjust = 0;
  let oppScore = 0;

  for (const e of activeEvents(events)) {
    switch (e.type) {
      case 'OPP_SCORE':
        oppScore += e.value ?? 0;
        oppByPeriod.set(e.period, (oppByPeriod.get(e.period) ?? 0) + (e.value ?? 0));
        continue;
      case 'SCORE_ADJUST':
        if (e.team === 'opp') {
          oppScore += e.value ?? 0;
          oppByPeriod.set(e.period, (oppByPeriod.get(e.period) ?? 0) + (e.value ?? 0));
        } else usAdjust += e.value ?? 0;
        continue;
      case 'SUB_IN': case 'SUB_OUT': case 'PERIOD_START': case 'PERIOD_END':
        continue;
      default: {
        const type = e.type;
        let line = unattributed;
        if (e.playerId) {
          line = players.get(e.playerId) ?? emptyLine();
          players.set(e.playerId, line);
        }
        apply(line, type, e.turnoverType);
        const p = byPeriod.get(e.period) ?? emptyLine();
        apply(p, type, e.turnoverType);
        byPeriod.set(e.period, p);
      }
    }
  }

  let team = unattributed;
  for (const l of players.values()) team = addLines(team, l);
  return {
    players,
    unattributed,
    team,
    byPeriod,
    usAdjust,
    ourScore: points(team) + usAdjust,
    oppScore,
    oppByPeriod,
  };
}

/**
 * Reconciliation check: team totals must equal the sum of player lines plus
 * unattributed. Returns the list of mismatched fields (empty = consistent).
 */
export function reconcile(box: BoxScore): string[] {
  let sum = box.unattributed;
  for (const l of box.players.values()) sum = addLines(sum, l);
  const bad: string[] = [];
  for (const k of ['fg2m', 'fg2a', 'fg3m', 'fg3a', 'ftm', 'fta', 'oreb', 'dreb', 'ast', 'stl', 'blk', 'tov', 'pf'] as const) {
    if (sum[k] !== box.team[k]) bad.push(k);
  }
  return bad;
}

/** Aggregate many game lines. Percentages are then computed from the summed makes/attempts. */
export function sumLines(lines: Iterable<StatLine>): StatLine {
  let out = emptyLine();
  for (const l of lines) out = addLines(out, l);
  return out;
}

export interface SeasonLine {
  games: number;
  minutesMs: number;
  totals: StatLine;
  /** Per-game averages of counting stats. */
  perGame: { pts: number; reb: number; ast: number; stl: number; blk: number; tov: number; pf: number; min: number };
  fgPct: number | null;
  fg3Pct: number | null;
  ftPct: number | null;
}

/** Season line from per-game lines. Never averages game percentages. */
export function seasonLine(gameLines: { line: StatLine; minutesMs: number }[]): SeasonLine {
  const totals = sumLines(gameLines.map((g) => g.line));
  const minutesMs = gameLines.reduce((s, g) => s + g.minutesMs, 0);
  const n = gameLines.length;
  const avg = (v: number) => (n ? v / n : 0);
  return {
    games: n,
    minutesMs,
    totals,
    perGame: {
      pts: avg(points(totals)),
      reb: avg(reb(totals)),
      ast: avg(totals.ast),
      stl: avg(totals.stl),
      blk: avg(totals.blk),
      tov: avg(totals.tov),
      pf: avg(totals.pf),
      min: avg(minutesMs / 60000),
    },
    fgPct: fgPct(totals),
    fg3Pct: fg3Pct(totals),
    ftPct: ftPct(totals),
  };
}
