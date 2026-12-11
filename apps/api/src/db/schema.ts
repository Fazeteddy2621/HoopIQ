import { sql } from 'drizzle-orm';
import {
  pgTable, uuid, text, integer, bigint, real, boolean, jsonb, date, index, uniqueIndex, primaryKey, pgEnum, check, customType,
} from 'drizzle-orm/pg-core';
import { GAME_EVENT_TYPES, TURNOVER_TYPES, EVENT_SOURCES, POSITIONS, NOTE_CATEGORIES, type GameSettings, type ClockState } from '@hoopiq/shared';

/**
 * timestamptz exposed to the app as an ISO-8601 string ("2026-12-11T19:40:00.000Z"),
 * so API responses always use the same format the shared Zod schemas validate.
 */
const timestamptz = customType<{ data: string; driverData: string | Date }>({
  dataType: () => 'timestamp with time zone',
  fromDriver: (v) => new Date(v).toISOString(),
  toDriver: (v) => v,
});
const ts = (name: string) => timestamptz(name);
const createdAt = () => ts('created_at').notNull().default(sql`now()`);
const updatedAt = () => ts('updated_at').notNull().default(sql`now()`);

export const teamRole = pgEnum('team_role', ['owner', 'coach', 'viewer']);
export const gameStatus = pgEnum('game_status', ['scheduled', 'live', 'final']);
export const eventType = pgEnum('game_event_type', GAME_EVENT_TYPES);
export const turnoverType = pgEnum('turnover_type', TURNOVER_TYPES);
export const eventSource = pgEnum('event_source', EVENT_SOURCES);
export const position = pgEnum('position', POSITIONS);
export const noteCategory = pgEnum('note_category', NOTE_CATEGORIES);

// ───────────────────────── Users & auth ─────────────────────────

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull(),
  passwordHash: text('password_hash').notNull(),
  displayName: text('display_name').notNull(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('users_email_uq').on(t.email)]);

export const sessions = pgTable('sessions', {
  /** SHA-256 of the opaque session token; the raw token only lives in the httpOnly cookie. */
  tokenHash: text('token_hash').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: ts('expires_at').notNull(),
  createdAt: createdAt(),
  userAgent: text('user_agent'),
}, (t) => [index('sessions_user_idx').on(t.userId)]);

// ───────────────────────── Teams, seasons, players ─────────────────────────

export const teams = pgTable('teams', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  shortName: text('short_name'),
  info: text('info'),
  primaryColor: text('primary_color'),
  logoPath: text('logo_path'),
  settings: jsonb('settings').$type<GameSettings>().notNull(),
  currentSeasonId: uuid('current_season_id'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Access control: a user sees a team only through membership. */
export const teamMembers = pgTable('team_members', {
  teamId: uuid('team_id').notNull().references(() => teams.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  role: teamRole('role').notNull().default('coach'),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.teamId, t.userId] }), index('team_members_user_idx').on(t.userId)]);

export const seasons = pgTable('seasons', {
  id: uuid('id').primaryKey().defaultRandom(),
  teamId: uuid('team_id').notNull().references(() => teams.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  startDate: date('start_date', { mode: 'string' }),
  endDate: date('end_date', { mode: 'string' }),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('seasons_team_name_uq').on(t.teamId, t.name)]);

export const players = pgTable('players', {
  /** Internal identity — independent of jersey number, which can change. */
  id: uuid('id').primaryKey().defaultRandom(),
  teamId: uuid('team_id').notNull().references(() => teams.id, { onDelete: 'cascade' }),
  firstName: text('first_name').notNull(),
  lastName: text('last_name').notNull(),
  jerseyNumber: text('jersey_number').notNull(),
  position: position('position'),
  heightCm: integer('height_cm'),
  notes: text('notes'),
  photoPath: text('photo_path'),
  active: boolean('active').notNull().default(true),
  archivedAt: ts('archived_at'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index('players_team_idx').on(t.teamId),
  // No two non-archived players on a team may share a jersey number.
  uniqueIndex('players_team_jersey_uq').on(t.teamId, t.jerseyNumber).where(sql`${t.archivedAt} is null`),
]);

// ───────────────────────── Games & events ─────────────────────────

export const games = pgTable('games', {
  id: uuid('id').primaryKey().defaultRandom(),
  teamId: uuid('team_id').notNull().references(() => teams.id, { onDelete: 'cascade' }),
  seasonId: uuid('season_id').notNull().references(() => seasons.id, { onDelete: 'restrict' }),
  opponent: text('opponent').notNull(),
  scheduledAt: ts('scheduled_at').notNull(),
  location: text('location'),
  homeAway: text('home_away').$type<'home' | 'away' | 'neutral'>().notNull().default('home'),
  status: gameStatus('status').notNull().default('scheduled'),
  /** Snapshot of period settings at game creation — later team-setting changes never rewrite history. */
  settings: jsonb('settings').$type<GameSettings>().notNull(),
  clock: jsonb('clock').$type<ClockState>(),
  /** Device time of the op that last set the clock (last-write-wins for clock state). */
  clockUpdatedAt: ts('clock_updated_at'),
  info: text('info'),
  startedAt: ts('started_at'),
  finalizedAt: ts('finalized_at'),
  /** Optimistic-concurrency version for game metadata edits. */
  version: integer('version').notNull().default(1),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('games_team_season_idx').on(t.teamId, t.seasonId, t.scheduledAt)]);

export const gamePlayers = pgTable('game_players', {
  gameId: uuid('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
  playerId: uuid('player_id').notNull().references(() => players.id, { onDelete: 'restrict' }),
  starter: boolean('starter').notNull().default(false),
  /** Jersey worn in this game (history-safe if the number changes later). */
  jerseyNumber: text('jersey_number').notNull(),
  /** Manual minutes correction. When set, overrides minutes derived from substitutions. */
  minutesOverrideMs: integer('minutes_override_ms'),
}, (t) => [primaryKey({ columns: [t.gameId, t.playerId] }), index('game_players_player_idx').on(t.playerId)]);

export const gameEvents = pgTable('game_events', {
  /** Client-generated UUID: the idempotency key. Re-sending the same event is a no-op. */
  id: uuid('id').primaryKey(),
  gameId: uuid('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
  type: eventType('type').notNull(),
  playerId: uuid('player_id').references(() => players.id, { onDelete: 'restrict' }),
  period: integer('period').notNull(),
  clockMs: integer('clock_ms').notNull(),
  value: integer('value'),
  team: text('team').$type<'us' | 'opp'>(),
  turnoverType: turnoverType('turnover_type'),
  source: eventSource('source').notNull().default('live'),
  correctsEventId: uuid('corrects_event_id'),
  aiEventId: uuid('ai_event_id'),
  videoMs: integer('video_ms'),
  recordedAt: ts('recorded_at').notNull(),
  receivedAt: ts('received_at').notNull().default(sql`now()`),
  recordedBy: uuid('recorded_by').references(() => users.id, { onDelete: 'set null' }),
  voidedAt: ts('voided_at'),
  voidReason: text('void_reason'),
  voidedBy: uuid('voided_by').references(() => users.id, { onDelete: 'set null' }),
}, (t) => [
  index('game_events_game_idx').on(t.gameId, t.period, t.clockMs),
  index('game_events_player_idx').on(t.playerId),
  // An AI detection can be confirmed into the official record at most once.
  uniqueIndex('game_events_ai_event_uq').on(t.aiEventId).where(sql`${t.aiEventId} is not null`),
  check('game_events_period_ck', sql`${t.period} between 1 and 20`),
  check('game_events_clock_ck', sql`${t.clockMs} >= 0`),
]);

/** Append-only audit trail for every change to the official record. */
export const eventAudit = pgTable('event_audit', {
  id: uuid('id').primaryKey().defaultRandom(),
  gameId: uuid('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
  eventId: uuid('event_id'),
  action: text('action').$type<'record' | 'void' | 'game_update' | 'finalize' | 'reopen' | 'minutes_override'>().notNull(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  detail: jsonb('detail').$type<Record<string, unknown>>(),
  at: createdAt(),
}, (t) => [index('event_audit_game_idx').on(t.gameId, t.at)]);

/** Applied sync operations (idempotency ledger for offline clients). */
export const syncOps = pgTable('sync_ops', {
  opId: uuid('op_id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  gameId: uuid('game_id').references(() => games.id, { onDelete: 'cascade' }),
  status: text('status').$type<'applied' | 'rejected'>().notNull(),
  error: text('error'),
  appliedAt: createdAt(),
});

// ───────────────────────── Notes ─────────────────────────

export const notes = pgTable('notes', {
  id: uuid('id').primaryKey(),
  teamId: uuid('team_id').notNull().references(() => teams.id, { onDelete: 'cascade' }),
  playerId: uuid('player_id').references(() => players.id, { onDelete: 'set null' }),
  gameId: uuid('game_id').references(() => games.id, { onDelete: 'set null' }),
  category: noteCategory('category').notNull().default('general'),
  body: text('body').notNull(),
  noteDate: date('note_date', { mode: 'string' }).notNull(),
  /** Game clock position, for quick notes during live games. */
  period: integer('period'),
  clockMs: integer('clock_ms'),
  /** Timestamp note on a video: removing the video keeps the note and drops the link. */
  videoId: uuid('video_id').references(() => videos.id, { onDelete: 'set null' }),
  videoMs: integer('video_ms'),
  authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),
  version: integer('version').notNull().default(1),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index('notes_team_date_idx').on(t.teamId, t.noteDate),
  index('notes_player_idx').on(t.playerId),
  index('notes_game_idx').on(t.gameId),
  index('notes_video_idx').on(t.videoId),
  index('notes_search_idx').using('gin', sql`to_tsvector('english', ${t.body})`),
]);

// ───────────────────────── Video (HoopIQ) ─────────────────────────

export const videoStatus = pgEnum('video_status', ['uploading', 'queued', 'processing', 'ready', 'failed']);
export const jobStatus = pgEnum('job_status', ['queued', 'running', 'complete', 'failed']);

/** Contact-sheet thumbnails: `count` frames, `interval` ms apart, tiled `cols` wide in one JPEG. */
export interface SpriteInfo { intervalMs: number; count: number; cols: number; rows: number; width: number; height: number }
/** A stretch of the recording that looks like a stoppage. Only ever a suggestion: a person confirms quarters. */
export interface BreakSuggestion { startMs: number; endMs: number; signals: ('black' | 'frozen' | 'silent')[] }

export const videos = pgTable('videos', {
  id: uuid('id').primaryKey().defaultRandom(),
  teamId: uuid('team_id').notNull().references(() => teams.id, { onDelete: 'cascade' }),
  gameId: uuid('game_id').references(() => games.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  originalFilename: text('original_filename').notNull(),
  contentType: text('content_type').notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  /** File.lastModified from the uploading device: with name + size, identifies the same file when resuming. */
  fileLastModified: bigint('file_last_modified', { mode: 'number' }),
  partSize: integer('part_size').notNull(),
  partCount: integer('part_count').notNull(),
  status: videoStatus('status').notNull().default('uploading'),
  storageKey: text('storage_key'),
  posterKey: text('poster_key'),
  spriteKey: text('sprite_key'),
  sprite: jsonb('sprite').$type<SpriteInfo>(),
  /** H.264 playback copy, only made when the original will not play in browsers. The original is always kept. */
  proxyKey: text('proxy_key'),
  durationMs: integer('duration_ms'),
  width: integer('width'),
  height: integer('height'),
  videoCodec: text('video_codec'),
  audioCodec: text('audio_codec'),
  fps: real('fps'),
  /** Recording start from the file's metadata (if the camera wrote one). */
  recordedAt: ts('recorded_at'),
  /** Wall-clock time of video position 0, used to place tracked game events on the timeline. */
  videoStartAt: ts('video_start_at'),
  breakSuggestions: jsonb('break_suggestions').$type<BreakSuggestion[]>(),
  error: text('error'),
  uploadedBy: uuid('uploaded_by').references(() => users.id, { onDelete: 'set null' }),
  /** The uploader confirmed they may store this footage (it can include minors). */
  consentAt: ts('consent_at').notNull(),
  uploadedAt: ts('uploaded_at'),
  readyAt: ts('ready_at'),
  version: integer('version').notNull().default(1),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('videos_team_idx').on(t.teamId, t.createdAt), index('videos_game_idx').on(t.gameId)]);

export const videoUploadParts = pgTable('video_upload_parts', {
  videoId: uuid('video_id').notNull().references(() => videos.id, { onDelete: 'cascade' }),
  partNumber: integer('part_number').notNull(),
  size: integer('size').notNull(),
  sha256: text('sha256').notNull(),
  receivedAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.videoId, t.partNumber] })]);

/** Persistent processing job: the source of truth for the Processing Center (the queue only delivers work). */
export const videoJobs = pgTable('video_jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  videoId: uuid('video_id').notNull().references(() => videos.id, { onDelete: 'cascade' }),
  status: jobStatus('status').notNull().default('queued'),
  stage: text('stage').notNull().default('queued'),
  /** 0..1 across the whole job. */
  progress: real('progress').notNull().default(0),
  etaSeconds: integer('eta_seconds'),
  error: text('error'),
  attempts: integer('attempts').notNull().default(0),
  queuedAt: createdAt(),
  startedAt: ts('started_at'),
  finishedAt: ts('finished_at'),
  updatedAt: updatedAt(),
}, (t) => [index('video_jobs_video_idx').on(t.videoId, t.queuedAt)]);

/** A long recording divided into analysis segments (analysed in Phase 5; timestamps stay in original-video ms). */
export const videoSegments = pgTable('video_segments', {
  videoId: uuid('video_id').notNull().references(() => videos.id, { onDelete: 'cascade' }),
  index: integer('index').notNull(),
  startMs: integer('start_ms').notNull(),
  endMs: integer('end_ms').notNull(),
  analysisStatus: text('analysis_status').$type<'pending' | 'running' | 'complete' | 'failed'>().notNull().default('pending'),
}, (t) => [primaryKey({ columns: [t.videoId, t.index] })]);

/** Quarter / overtime boundaries on a video, always set or confirmed by a person. */
export const videoPeriods = pgTable('video_periods', {
  videoId: uuid('video_id').notNull().references(() => videos.id, { onDelete: 'cascade' }),
  period: integer('period').notNull(),
  startMs: integer('start_ms').notNull(),
  endMs: integer('end_ms'),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: updatedAt(),
}, (t) => [
  primaryKey({ columns: [t.videoId, t.period] }),
  check('video_periods_period_ck', sql`${t.period} between 1 and 20`),
  check('video_periods_range_ck', sql`${t.startMs} >= 0 and (${t.endMs} is null or ${t.endMs} > ${t.startMs})`),
]);
