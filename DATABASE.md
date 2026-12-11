# Database

PostgreSQL, schema defined in `apps/api/src/db/schema.ts` (Drizzle ORM). Migrations live in
`apps/api/migrations` and are applied automatically when the API starts (`npm run db:migrate` to
apply manually). To change the schema: edit `schema.ts`, run `npm run db:generate`, commit the SQL.

## Tables

| Table | Purpose | Notable constraints |
|---|---|---|
| `users` | Accounts | unique email |
| `sessions` | Login sessions | stores SHA-256 of token only; expiry |
| `teams` | Team info + default `settings` (periods, minutes, OT, foul limit) | |
| `team_members` | Access control (owner / coach / viewer) | PK (team, user) |
| `seasons` | Seasons per team; `teams.current_season_id` points at one | unique (team, name) |
| `players` | Roster. Internal UUID independent of jersey number | unique (team, jersey) **among non-archived players** |
| `games` | Opponent, date, location, status (scheduled/live/final), **snapshot of settings**, clock state + `clock_updated_at`, version | |
| `game_players` | Who dressed for a game, starter flag, jersey worn, manual minutes override | PK (game, player) |
| `game_events` | Immutable statistical/game events (see below) | PK = client UUID; unique `ai_event_id`; period/clock checks |
| `event_audit` | Append-only trail of record / void / edits / finalize / reopen | |
| `sync_ops` | Idempotency ledger for offline clients | PK = op UUID |
| `notes` | Coaching notes by team/player/game/date/video timestamp, 8 categories | full-text index on body; `video_id` → videos (set null on delete) |
| `videos` | One recording: file info, upload layout, status (uploading/queued/processing/ready/failed), storage keys (never sent to clients), probe metadata, thumbnail sprite layout, `video_start_at` (alignment), break suggestions, consent time, version | linked game set null on game delete |
| `video_upload_parts` | Received upload parts with size + SHA-256 (resume state) | PK (video, part); deleted once the original is stored |
| `video_jobs` | Persistent processing job: status, stage, progress, ETA, error, attempts | cascade with video |
| `video_segments` | Analysis segments in original-video ms (analysis status for Phase 5) | PK (video, index) |
| `video_periods` | Quarter/OT boundaries, always set or confirmed by a coach | PK (video, period); `end > start`; API rejects overlaps and out-of-range times |

Migrations: `0000_init`, `0001_game_clock_updated` (clock last-write-wins timestamp), `0002_fixed_skreet` (video tables, notes → videos FK).

Video timeline placement: a tracked event's video position is its own `video_ms` when set, otherwise
`recorded_at − videos.video_start_at`. `video_start_at` defaults to the recording time in the file's
metadata and is adjusted by the coach ("sync to a play"). Events outside the recording are counted,
not shown.

Notes search uses the `notes_search_idx` GIN index (`to_tsvector('english', body)` with
`websearch_to_tsquery`), combined with a case-insensitive substring match for partial words. Note
edits use the `version` column (optimistic concurrency: a stale edit returns 409).

All timestamps are `timestamptz` and are returned by the API as ISO-8601 UTC strings.

Tables for Phases 5–7 (tracking records, AI-detected /
confirmed / rejected events, highlight clips & reels, reports, development goals, practice
recommendations, AI conversations, exports) will be added by later migrations when their features
are implemented.

## `game_events`

| Column | Meaning |
|---|---|
| `id` | Client-generated UUID — idempotency key |
| `type` | FG2_MADE, FG2_MISS, FG3_MADE, FG3_MISS, FT_MADE, FT_MISS, OREB, DREB, AST, STL, BLK, TOV, PF, OPP_SCORE, SCORE_ADJUST, SUB_IN, SUB_OUT, PERIOD_START, PERIOD_END |
| `player_id` | NULL = team / unattributed |
| `period`, `clock_ms` | Game position (clock remaining) |
| `value`, `team` | Points for OPP_SCORE; signed delta + side for SCORE_ADJUST |
| `turnover_type` | bad_pass, lost_ball, traveling, offensive_foul, out_of_bounds, shot_clock, other, unknown |
| `source` | live / manual / ai_confirmed |
| `corrects_event_id` | The event this one replaces |
| `ai_event_id` | Set when confirmed from an AI detection — **unique**, so it can never be counted twice |
| `voided_at`, `void_reason`, `voided_by` | Undo/correction. Voided events never count |

## Statistical integrity rules (enforced + tested)

1. Points = 2PM×2 + 3PM×3 + FTM.
2. FG% = (2PM+3PM)/(2PA+3PA); 3P%, FT% from their own makes/attempts; zero attempts → no percentage.
3. Season percentages come from aggregate makes/attempts, never averaged game percentages.
4. A player's turnover counts once for the player and once in the team total.
5. Unattributed team events remain a separate, visible line.
6. Team totals reconcile with player lines + unattributed.
7. Voided events never count; a replayed event (same id) counts once.
8. Rejected AI events never enter `game_events`; confirmed AI events are unique by `ai_event_id`.
9. Players with game history cannot be hard-deleted (archive instead); `game_events.player_id` uses `ON DELETE RESTRICT`.
10. Each game stores a snapshot of its period settings so later team-setting changes never rewrite history.
