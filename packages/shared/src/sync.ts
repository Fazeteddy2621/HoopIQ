import { z } from 'zod';
import { gameEventSchema } from './events.ts';
import { gameSettingsSchema } from './schemas.ts';

/**
 * Offline sync protocol.
 *
 * The live tracker never writes to the server directly. Every change is an
 * operation with its own UUID, stored in the device's outbox and sent to
 * POST /api/sync in order. The server applies each op at most once (op ledger)
 * and every entity id is client-generated, so retries can never duplicate data.
 *
 * Ops that would silently overwrite someone else's change (stale `baseVersion`)
 * or modify a finalized game without explicit confirmation are rejected and
 * surfaced to the user — never dropped.
 */

export const clockStateSchema = z.object({
  period: z.int().min(1).max(20),
  clockMs: z.int().min(0).max(60 * 60000),
  running: z.boolean(),
  anchorAt: z.number().int().nonnegative(),
});

export const homeAwaySchema = z.enum(['home', 'away', 'neutral']);

export const gameCreateSchema = z.object({
  id: z.uuid(),
  teamId: z.uuid(),
  seasonId: z.uuid(),
  opponent: z.string().trim().min(1).max(80),
  scheduledAt: z.iso.datetime(),
  location: z.string().trim().max(120).nullable().default(null),
  homeAway: homeAwaySchema.default('home'),
  info: z.string().max(2000).nullable().default(null),
  settings: gameSettingsSchema,
  roster: z
    .array(z.object({ playerId: z.uuid(), starter: z.boolean().default(false), jerseyNumber: z.string().max(3) }))
    .max(30),
});
export type GameCreate = z.infer<typeof gameCreateSchema>;

export const gameMetaSchema = z.object({
  opponent: z.string().trim().min(1).max(80).optional(),
  scheduledAt: z.iso.datetime().optional(),
  location: z.string().trim().max(120).nullable().optional(),
  homeAway: homeAwaySchema.optional(),
  info: z.string().max(2000).nullable().optional(),
});
export type GameMeta = z.infer<typeof gameMetaSchema>;

export const NOTE_CATEGORIES = [
  'offense', 'defense', 'rebounding', 'ball_handling', 'effort', 'team_chemistry', 'player_observation', 'general',
] as const;
export const NOTE_CATEGORY_LABELS: Record<(typeof NOTE_CATEGORIES)[number], string> = {
  offense: 'Offense', defense: 'Defense', rebounding: 'Rebounding', ball_handling: 'Ball Handling', effort: 'Effort',
  team_chemistry: 'Team Chemistry', player_observation: 'Individual Player Observation', general: 'General Notes',
};

export const noteCreateSchema = z.object({
  id: z.uuid(),
  teamId: z.uuid(),
  playerId: z.uuid().nullable().default(null),
  gameId: z.uuid().nullable().default(null),
  category: z.enum(NOTE_CATEGORIES).default('general'),
  body: z.string().trim().min(1).max(5000),
  noteDate: z.iso.date(),
  period: z.int().min(1).max(20).nullable().default(null),
  clockMs: z.int().min(0).nullable().default(null),
  /** Timestamp note on a recording: position in the original video, in ms. */
  videoId: z.uuid().nullable().default(null),
  videoMs: z.int().min(0).nullable().default(null),
});
export type NoteCreate = z.infer<typeof noteCreateSchema>;

const base = { opId: z.uuid(), createdAt: z.iso.datetime() };

export const syncOpSchema = z.discriminatedUnion('kind', [
  z.object({ ...base, kind: z.literal('game.create'), game: gameCreateSchema }),
  z.object({
    ...base,
    kind: z.literal('game.meta'),
    gameId: z.uuid(),
    /** The version the edit was based on. Mismatch → rejected as a conflict (no silent overwrite). */
    baseVersion: z.int().min(1),
    patch: gameMetaSchema,
  }),
  z.object({
    ...base,
    kind: z.literal('game.state'),
    gameId: z.uuid(),
    /** Clock is device state: last write (by createdAt) wins. */
    clock: clockStateSchema,
    status: z.enum(['live', 'final']).optional(),
  }),
  z.object({
    ...base,
    kind: z.literal('game.roster'),
    gameId: z.uuid(),
    playerId: z.uuid(),
    jerseyNumber: z.string().max(3),
    starter: z.boolean().default(false),
  }),
  z.object({
    ...base,
    kind: z.literal('game.minutes'),
    gameId: z.uuid(),
    playerId: z.uuid(),
    minutesOverrideMs: z.int().min(0).max(5 * 3600_000).nullable(),
    confirmFinal: z.boolean().default(false),
  }),
  z.object({
    ...base,
    kind: z.literal('event.record'),
    event: gameEventSchema,
    /** Required to change statistics of a game that is already final. */
    confirmFinal: z.boolean().default(false),
  }),
  z.object({
    ...base,
    kind: z.literal('event.void'),
    gameId: z.uuid(),
    eventId: z.uuid(),
    reason: z.string().max(200),
    confirmFinal: z.boolean().default(false),
  }),
  z.object({ ...base, kind: z.literal('note.create'), note: noteCreateSchema }),
]);
export type SyncOp = z.infer<typeof syncOpSchema>;
export type SyncOpInput = z.input<typeof syncOpSchema>;

export const syncRequestSchema = z.object({ ops: z.array(syncOpSchema).min(1).max(200) });

export type SyncResultStatus = 'applied' | 'duplicate' | 'rejected';
export interface SyncResult {
  opId: string;
  status: SyncResultStatus;
  /** For rejected ops: machine code + human message. */
  code?: 'conflict' | 'game_final' | 'not_found' | 'forbidden' | 'invalid';
  message?: string;
}
