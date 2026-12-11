import type { GameEvent } from './events.ts';
import { activeEvents } from './stats.ts';

export interface PeriodConfig {
  /** Regulation periods (4 quarters, 2 halves, ...). */
  periods: number;
  periodLengthMs: number;
  overtimeLengthMs: number;
}

export function periodLength(cfg: PeriodConfig, period: number): number {
  return period <= cfg.periods ? cfg.periodLengthMs : cfg.overtimeLengthMs;
}

export function periodLabel(cfg: Pick<PeriodConfig, 'periods'>, period: number): string {
  if (period > cfg.periods) {
    const ot = period - cfg.periods;
    return ot === 1 ? 'OT' : `${ot}OT`;
  }
  if (cfg.periods === 2) return period === 1 ? 'H1' : 'H2';
  return `Q${period}`;
}

/** Game time elapsed (ms) at a given period/clock position. Monotonic across periods; breaks don't count. */
export function elapsedAt(cfg: PeriodConfig, period: number, clockMs: number): number {
  let ms = 0;
  for (let p = 1; p < period; p++) ms += periodLength(cfg, p);
  const len = periodLength(cfg, period);
  return ms + Math.max(0, len - Math.min(clockMs, len));
}

export interface MinutesResult {
  minutesMs: Map<string, number>;
  onCourt: Set<string>;
  /** Stints, for lineup history. */
  stints: { playerId: string; startMs: number; endMs: number | null }[];
  /** Human-readable data-quality warnings (incomplete substitution records). */
  warnings: string[];
}

/**
 * Derive playing time from SUB_IN / SUB_OUT events and the game clock.
 * Tolerates incomplete data: a SUB_OUT with no matching SUB_IN is reported
 * as a warning rather than inventing a start time.
 *
 * @param nowElapsedMs game time to close still-open stints at (current clock for a live game, end of game for a final one).
 */
export function computeMinutes(events: readonly GameEvent[], cfg: PeriodConfig, nowElapsedMs: number): MinutesResult {
  const subs = activeEvents(events)
    .filter((e) => e.type === 'SUB_IN' || e.type === 'SUB_OUT')
    .map((e) => ({ e, t: elapsedAt(cfg, e.period, e.clockMs) }))
    .sort((a, b) => a.t - b.t || a.e.recordedAt.localeCompare(b.e.recordedAt));

  const since = new Map<string, number>();
  const minutesMs = new Map<string, number>();
  const stints: MinutesResult['stints'] = [];
  const warnings: string[] = [];

  for (const { e, t } of subs) {
    const pid = e.playerId;
    if (!pid) continue;
    if (e.type === 'SUB_IN') {
      if (since.has(pid)) { warnings.push(`Player ${pid} subbed in while already on court`); continue; }
      since.set(pid, t);
    } else {
      const start = since.get(pid);
      if (start === undefined) { warnings.push(`Player ${pid} subbed out without a recorded entry`); continue; }
      since.delete(pid);
      minutesMs.set(pid, (minutesMs.get(pid) ?? 0) + Math.max(0, t - start));
      stints.push({ playerId: pid, startMs: start, endMs: t });
    }
  }
  for (const [pid, start] of since) {
    minutesMs.set(pid, (minutesMs.get(pid) ?? 0) + Math.max(0, nowElapsedMs - start));
    stints.push({ playerId: pid, startMs: start, endMs: null });
  }
  return { minutesMs, onCourt: new Set(since.keys()), stints, warnings };
}

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  if (ms < 60000 && ms > 0) {
    // Under a minute: show tenths like a real scoreboard.
    return (Math.ceil(ms / 100) / 10).toFixed(1);
  }
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatMinutes(ms: number): string {
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
