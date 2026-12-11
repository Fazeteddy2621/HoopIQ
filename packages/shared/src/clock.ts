import { periodLength, type PeriodConfig } from './minutes.ts';
import type { GameSettings } from './schemas.ts';

/**
 * Game clock state. Stored (not ticked): when running, the remaining time is
 * derived from the wall-clock anchor, so a refresh or app restart resumes
 * exactly where the clock should be.
 */
export interface ClockState {
  period: number;
  /** Remaining ms at `anchorAt`. */
  clockMs: number;
  running: boolean;
  /** Wall-clock ms since epoch when the clock was last started, stopped, or set. */
  anchorAt: number;
}

export function periodConfig(s: GameSettings): PeriodConfig {
  return {
    periods: s.periods,
    periodLengthMs: Math.round(s.periodMinutes * 60000),
    overtimeLengthMs: Math.round(s.overtimeMinutes * 60000),
  };
}

export function initialClock(cfg: PeriodConfig, now = Date.now()): ClockState {
  return { period: 1, clockMs: periodLength(cfg, 1), running: false, anchorAt: now };
}

export function remainingMs(c: ClockState, now = Date.now()): number {
  if (!c.running) return c.clockMs;
  return Math.max(0, c.clockMs - Math.max(0, now - c.anchorAt));
}

export function startClock(c: ClockState, now = Date.now()): ClockState {
  if (c.running || c.clockMs <= 0) return c;
  return { ...c, running: true, anchorAt: now };
}

export function stopClock(c: ClockState, now = Date.now()): ClockState {
  if (!c.running) return c;
  return { ...c, running: false, clockMs: remainingMs(c, now), anchorAt: now };
}

/** Manually set remaining time (clock correction). Always stops the clock. */
export function setClock(c: ClockState, ms: number, cfg: PeriodConfig, now = Date.now()): ClockState {
  const max = periodLength(cfg, c.period);
  return { ...c, running: false, clockMs: Math.min(max, Math.max(0, Math.round(ms))), anchorAt: now };
}

/** Move to the next period (or overtime) with a full clock, stopped. */
export function nextPeriod(c: ClockState, cfg: PeriodConfig, now = Date.now()): ClockState {
  const period = c.period + 1;
  return { period, clockMs: periodLength(cfg, period), running: false, anchorAt: now };
}

export function isHalftimeAfter(cfg: PeriodConfig, period: number): boolean {
  return cfg.periods % 2 === 0 && period === cfg.periods / 2;
}
