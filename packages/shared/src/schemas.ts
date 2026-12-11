import { z } from 'zod';

/** Request/response schemas shared by the API (validation) and the web app (forms). */

export const POSITIONS = ['PG', 'SG', 'SF', 'PF', 'C', 'G', 'F'] as const;

export const registerSchema = z.object({
  email: z.email().max(254).transform((s) => s.toLowerCase().trim()),
  password: z.string().min(10, 'Use at least 10 characters').max(200),
  displayName: z.string().trim().min(1).max(80),
});
export const loginSchema = z.object({
  email: z.email().transform((s) => s.toLowerCase().trim()),
  password: z.string().min(1).max(200),
});

export const gameSettingsSchema = z.object({
  periods: z.int().min(1).max(8).default(4),
  periodMinutes: z.number().min(1).max(30).default(8),
  overtimeMinutes: z.number().min(1).max(15).default(4),
  foulLimit: z.int().min(1).max(10).default(5),
});
export type GameSettings = z.infer<typeof gameSettingsSchema>;

export const teamCreateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  shortName: z.string().trim().max(12).nullable().optional(),
  info: z.string().max(2000).nullable().optional(),
  primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
  settings: gameSettingsSchema.optional(),
  /** Creates the first season along with the team. */
  seasonName: z.string().trim().min(1).max(40),
});
export const teamUpdateSchema = teamCreateSchema.omit({ seasonName: true }).partial();

export const seasonCreateSchema = z.object({
  name: z.string().trim().min(1).max(40),
  startDate: z.iso.date().nullable().optional(),
  endDate: z.iso.date().nullable().optional(),
  makeCurrent: z.boolean().default(true),
});

export const playerCreateSchema = z.object({
  firstName: z.string().trim().min(1).max(50),
  lastName: z.string().trim().min(1).max(50),
  jerseyNumber: z.string().trim().regex(/^\d{1,2}$|^00$/, 'Jersey must be 0–99 or 00'),
  position: z.enum(POSITIONS).nullable().optional(),
  heightCm: z.int().min(90).max(250).nullable().optional(),
  notes: z.string().max(4000).nullable().optional(),
});
export const playerUpdateSchema = playerCreateSchema.partial().extend({
  active: z.boolean().optional(),
});
export type PlayerCreate = z.infer<typeof playerCreateSchema>;
