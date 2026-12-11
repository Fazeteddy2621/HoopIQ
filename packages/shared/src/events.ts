import { z } from 'zod';

/**
 * Every live-game action is an immutable, uniquely identified event.
 * Box scores, team totals, minutes and season stats are all DERIVED from
 * the event log — they are never stored as independently editable counters.
 *
 * Undo / correction never deletes: the original event is voided (with a
 * reason) and, for corrections, a replacement event references it.
 */

export const STAT_EVENT_TYPES = [
  'FG2_MADE',
  'FG2_MISS',
  'FG3_MADE',
  'FG3_MISS',
  'FT_MADE',
  'FT_MISS',
  'OREB',
  'DREB',
  'AST',
  'STL',
  'BLK',
  'TOV',
  'PF',
] as const;
export type StatEventType = (typeof STAT_EVENT_TYPES)[number];

export const GAME_EVENT_TYPES = [
  ...STAT_EVENT_TYPES,
  /** Opponent scoring (value = 1, 2 or 3). Opponents are tracked as a team, not by player. */
  'OPP_SCORE',
  /** Manual score correction (team = 'us' | 'opp', value = signed delta). Kept separate from player stats. */
  'SCORE_ADJUST',
  'SUB_IN',
  'SUB_OUT',
  'PERIOD_START',
  'PERIOD_END',
] as const;
export type GameEventType = (typeof GAME_EVENT_TYPES)[number];

export const TURNOVER_TYPES = [
  'bad_pass',
  'lost_ball',
  'traveling',
  'offensive_foul',
  'out_of_bounds',
  'shot_clock',
  'other',
  'unknown',
] as const;
export type TurnoverType = (typeof TURNOVER_TYPES)[number];

export const TURNOVER_LABELS: Record<TurnoverType, string> = {
  bad_pass: 'Bad pass',
  lost_ball: 'Lost ball',
  traveling: 'Traveling',
  offensive_foul: 'Offensive foul',
  out_of_bounds: 'Out of bounds',
  shot_clock: 'Shot clock violation',
  other: 'Other',
  unknown: 'Unknown',
};

export const EVENT_SOURCES = ['live', 'manual', 'ai_confirmed'] as const;
export type EventSource = (typeof EVENT_SOURCES)[number];

export const gameEventSchema = z.object({
  /** Client-generated UUID. Doubles as the idempotency key for sync. */
  id: z.uuid(),
  gameId: z.uuid(),
  type: z.enum(GAME_EVENT_TYPES),
  /** null = team / unattributed event (e.g. a team turnover or an unknown rebounder). */
  playerId: z.uuid().nullable(),
  /** Period number, 1-based. Periods beyond the regulation count are overtime. */
  period: z.int().min(1).max(20),
  /** Game clock remaining in the period, in milliseconds. */
  clockMs: z.int().min(0),
  /** OPP_SCORE: points (1-3). SCORE_ADJUST: signed delta. Otherwise unused. */
  value: z.int().min(-200).max(200).nullable().default(null),
  /** SCORE_ADJUST target. */
  team: z.enum(['us', 'opp']).nullable().default(null),
  turnoverType: z.enum(TURNOVER_TYPES).nullable().default(null),
  source: z.enum(EVENT_SOURCES).default('live'),
  /** If this event replaces another (a correction), the id of the original. */
  correctsEventId: z.uuid().nullable().default(null),
  /** Set when this event came from a confirmed AI detection. Unique: an AI event can be confirmed once. */
  aiEventId: z.uuid().nullable().default(null),
  /** Video timestamp (ms in the original recording), if known. */
  videoMs: z.int().min(0).nullable().default(null),
  /** Wall-clock time the action was recorded on the device (ISO). */
  recordedAt: z.iso.datetime(),
  /** Set when undone/corrected. Voided events never count toward statistics. */
  voidedAt: z.iso.datetime().nullable().default(null),
  voidReason: z.string().max(200).nullable().default(null),
});
export type GameEvent = z.infer<typeof gameEventSchema>;
export type GameEventInput = z.input<typeof gameEventSchema>;

/**
 * Sync operations. Each has its own UUID so the server can apply it
 * at-most-once regardless of how many times the client retries.
 */
export const syncOpSchema = z.discriminatedUnion('kind', [
  z.object({ opId: z.uuid(), kind: z.literal('event.record'), event: gameEventSchema }),
  z.object({
    opId: z.uuid(),
    kind: z.literal('event.void'),
    gameId: z.uuid(),
    eventId: z.uuid(),
    reason: z.string().max(200),
    voidedAt: z.iso.datetime(),
  }),
]);
export type SyncOp = z.infer<typeof syncOpSchema>;

export function isStatEvent(type: GameEventType): type is StatEventType {
  return (STAT_EVENT_TYPES as readonly string[]).includes(type);
}

/** Events that may not be attributed to "nobody" without meaning something. */
export const REQUIRES_PLAYER: ReadonlySet<GameEventType> = new Set(['SUB_IN', 'SUB_OUT']);
