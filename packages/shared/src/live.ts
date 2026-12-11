import type { GameEvent } from './events.ts';
import type { GameSettings } from './schemas.ts';
import { computeBoxScore, type BoxScore } from './stats.ts';
import { computeMinutes, elapsedAt, type MinutesResult } from './minutes.ts';
import { periodConfig, remainingMs, type ClockState } from './clock.ts';

export interface LiveState {
  box: BoxScore;
  minutes: MinutesResult;
  /** Personal fouls per player. */
  fouls: Map<string, number>;
  /** Team fouls in the current period (for bonus tracking). */
  teamFoulsThisPeriod: number;
  fouledOut: Set<string>;
  clockMs: number;
}

/** Everything the live tracker displays, derived from the event log + clock. */
export function deriveLiveState(
  events: readonly GameEvent[],
  settings: GameSettings,
  clock: ClockState,
  minutesOverride: ReadonlyMap<string, number | null> = new Map(),
  now = Date.now(),
): LiveState {
  const cfg = periodConfig(settings);
  const box = computeBoxScore(events);
  const clockMs = remainingMs(clock, now);
  const minutes = computeMinutes(events, cfg, elapsedAt(cfg, clock.period, clockMs));
  for (const [pid, ms] of minutesOverride) if (ms != null) minutes.minutesMs.set(pid, ms);
  const fouls = new Map<string, number>();
  const fouledOut = new Set<string>();
  for (const [pid, line] of box.players) {
    fouls.set(pid, line.pf);
    if (line.pf >= settings.foulLimit) fouledOut.add(pid);
  }
  return { box, minutes, fouls, teamFoulsThisPeriod: box.byPeriod.get(clock.period)?.pf ?? 0, fouledOut, clockMs };
}
