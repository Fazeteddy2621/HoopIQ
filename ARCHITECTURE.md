# Architecture

## Overview

```
apps/web        React 19 + Vite PWA (TypeScript). All devices. Talks to /api only.
apps/api        Fastify 5 (Node 22, TypeScript). Auth, authorization, validation, persistence.
packages/shared Pure TypeScript used by both: event types, Zod schemas, the stats engine.
PostgreSQL      Single source of truth for teams, players, games, events, notes, videos (and later AI).
apps/api worker Video worker (`npm run worker`): BullMQ on Redis, ffmpeg/ffprobe, writes to storage.
Storage         Local filesystem or any S3-compatible bucket (private), behind one `Storage` interface.
```

Planned additions (Phase 5+): a Python computer-vision service and an AI provider layer.

## Key decisions

### 1. Statistics are derived from an event log, never stored as editable counters
Every live action (2PM, 3PA, rebound, turnover, substitution, …) is an immutable `game_events` row
with a client-generated UUID. Box scores, team totals, per-period splits, minutes, and season
stats are computed by `packages/shared/src/stats.ts` and `minutes.ts`.

Why: this makes undo, corrections, audit history, offline sync, and AI-confirmed events
all the same operation, and guarantees each event counts exactly once.

- **Undo / correction** = void the original (with reason, who, when) + optionally record a replacement
  that references it (`corrects_event_id`). Nothing is deleted.
- **Team totals** = player lines + an explicit `unattributed` line. A reconciliation check
  (`reconcile()`) is part of the test suite.
- **Percentages** are computed from summed makes/attempts; zero attempts → `null` (shown as "—").
  Season percentages are never averages of game percentages.

### 2. Offline-first sync via idempotent operations
The client generates IDs, so replaying an event is a no-op (primary key) and every sync operation
carries its own `op_id` recorded in `sync_ops`.

- **Device first.** Every tracker action writes the local IndexedDB copy (Dexie: `games`, `events`,
  `notes`) *and* appends a sync op to the `outbox` in one transaction (`apps/web/src/lib/gameStore.ts`).
  The UI reads only the device copy, so tracking is identical online and offline.
- **Ops** (`packages/shared/src/sync.ts`): `game.create`, `game.meta`, `game.state` (clock/status),
  `game.roster`, `game.minutes`, `event.record`, `event.void`, `note.create`. `POST /api/sync` takes
  up to 200 in order; each is applied in its own transaction and recorded in the ledger, so a
  re-sent op returns `duplicate` and changes nothing.
- **Ordering.** Ops are sent in outbox order. If the server rejects one (`conflict`, `game_final`,
  `not_found`, `forbidden`, `invalid`) later ops for that game are held; the sync-status panel lets
  the coach re-apply with confirmation or discard and reload the server copy. Nothing is dropped silently.
- **Conflicts.** Clock state: last write wins by device timestamp. Game details: optimistic
  `baseVersion`, mismatch → `conflict`. Events never conflict (append-only; voiding is one-way).
  Final games accept changes only with `confirmFinal`, and each is audited.
- **Convergence.** After a game's ops are all accepted the device pulls the server copy; local
  pending state is never overwritten by it. Server list queries are refetched after each sync.
- **Offline shell.** The service worker precaches the app; API responses used by screens are cached
  in IndexedDB (`cache` store) as a fallback when the network is unavailable.
- **Clock.** Stored as `{period, clockMs, running, anchorAt}`; remaining time is derived from the
  anchor, so a refresh or app switch never loses running time.

### 3. Same code computes stats on device and on server
The live tracker computes box scores locally (works offline); the server uses the same functions
for history and season analytics. No drift between the two.

Season statistics (`packages/shared/src/season.ts`): `gameStats()` turns one game's event log into
box score, minutes and period scoring; `seasonStats()` aggregates **final games only**. A player gets
a game played when they logged minutes or any stat (dressed-but-did-not-play doesn't count). The API
(`GET /teams/:id/stats`, `GET /players/:id/stats`) loads a season's final games and runs these
functions; responses are cached on the device for offline viewing and refetched after every sync.

### Reports and exports
- **Reports** are routes outside the app shell (`/reports/...`) with a print stylesheet; "Print /
  Save as PDF" opens the system print dialog. Game reports are built from the on-device copy, so they
  work offline. Charts in reports are drawn at a fixed width so they print at the right size.
- **CSV** is generated in the browser from the same data (`packages/shared/src/csv.ts`), so exports
  work offline. Text cells that a spreadsheet would run as a formula are neutralised.

### 4. Authorization by team membership
Every data route resolves the team and checks `team_members` (owner / coach / viewer). Requests for
teams the user does not belong to return **404** so other users' data isn't even confirmed to exist.

### 5. Sessions
Opaque random token in an httpOnly, SameSite=Lax cookie; only its SHA-256 is stored. Argon2id for
passwords. Rate limiting on login/register. No secrets in frontend code.

### 6. Same-origin deployment
In development Vite proxies `/api` to the API. In production the API serves the built web app
itself when `WEB_DIST` is set (hashed assets cached for a year, `index.html`/`sw.js` revalidated,
client routes fall back to `index.html`, unknown `/api/*` stay JSON 404s), so cookies stay
first-party and CORS is unnecessary. The Docker image does exactly this, with the video worker embedded.

### 6a. Folders and share links
Folders are plain team-scoped groupings of clips. A share link freezes the clip ranges when it is
made (`share_links.items`) and a worker job (`share`) renders just those ranges into one MP4 with
the same cutter as reel export (`renderClips`). The public routes `/api/public/shares/:token[/video]`
need no session: the unguessable token is the permission. They never expose video ids, game
positions or the original recording, answer 404 for unknown, revoked or expired links, send
`X-Robots-Tag: noindex`, and are rate-limited per IP. The web page `/s/:token` is rendered outside
the signed-in app.

### 7. No placeholder screens
Navigation only shows sections that work. New sections are added to `NAV` in
`apps/web/src/components/AppShell.tsx` as each phase delivers them.

### 8. Video pipeline (Phase 4)

```
browser ──PUT part n (SHA-256 header)──▶ API ──stream──▶ VIDEO_DIR/staging/<video>/<n>.part
        ──POST complete────────────────▶ API: all parts present? → video_jobs row + BullMQ job
worker ◀── job ── Redis
worker: store original (parts joined, size verified) → ffprobe → poster + sprite (keyframes)
        → segments → playback copy only if needed → break detection → ready
```

- **The database is the source of truth.** BullMQ only delivers job ids. Each attempt writes
  stage, progress, ETA and errors to `video_jobs`, and the Processing Center polls the API. On
  start the worker re-queues saved jobs the queue lost. Stages are idempotent, so retries and
  crashed workers simply start the attempt again. Unreadable files fail immediately (no pointless
  retries). Missing tools or storage errors retry 3 times with exponential backoff.
- **Uploads are resumable by design.** The server chooses the part size, and parts may arrive in
  any order or repeat. Resuming checks name, size and the first part's checksum, so a different
  file is never stitched onto an upload. Part 1 must look like an ISO media file (`ftyp`), which
  is checked before anything is stored.
- **The original is never modified.** H.264 recordings are played as-is with HTTP Range
  requests. Other codecs get an H.264 playback copy and the original is kept.
- **Break detection only suggests.** Black or frozen stretches (silence adds evidence) of 20 s to
  25 min become suggestions. Quarters exist only once a coach confirms or marks them.
- **Deletion** removes the database rows first (so nothing can reach the files), then every
  object under the video's prefix and its staging folder. A worker that was mid-job notices and
  cleans up anything it wrote afterwards.
- **Web upload manager** (`lib/uploads.tsx`) sits above the router, so uploads survive
  navigation. It sends three parts at a time, retries with backoff, pauses on `offline` and
  resumes on `online`, holds a wake lock, and warns before the tab closes.

### 9. HoopIQ AI (Phase 5, on hold)

All of this is off unless `AI_FEATURES=on`: the server then reports AI as switched off, and the web
app hides the AI tab, assistant, AI reports and AI pipeline stages.

```
coach: range + jersey colours ──▶ API: estimate, cost cap ──▶ ai_runs row + BullMQ "analyze" job
worker: ffmpeg frames (1 fps, 768 px JPEG) per window of 10 (2 overlap)
        ──▶ AiProvider.analyzeWindow (Gemini or Claude vision, JSON-schema output validated by Zod)
        ──▶ one transaction per window: player_tracks, ai_events (deduped), unverified clips,
            progress (done_ms) + usage/cost
coach: AI review tab ──▶ confirm / correct / link / reject ──▶ game_events (source ai_confirmed)
```

- **Provider interface** (`apps/api/src/ai/provider.ts`): `analyzeWindow` and `runAgent`.
  Two implementations: `GeminiProvider` (Google AI Studio / Gemini API, `@google/genai`) and
  `AnthropicProvider` (Claude). `AI_PROVIDER` picks one; by default whichever key is set (Gemini first). Without a key, `UnconfiguredProvider` makes every
  AI route return 503. Tests inject a scripted provider through `buildApp(..., { ai })`. Production
  code contains no fake provider.
- **Identity is deterministic, not the model's guess.** The model only reports a jersey number and
  a read confidence. `resolveIdentity` suggests a roster player only for a legible number above
  `AI_IDENTITY_THRESHOLD` that matches exactly one rostered player. Otherwise the play is
  "Player not identified", with the reason. No faces, and never "nearest the ball".
- **Resumable runs.** Progress is committed per window (`windows_done`, `done_ms`), so a retry
  or crashed worker continues where it stopped, and windows already stored are never re-sent or
  re-billed. Transient provider errors retry with backoff. Auth/configuration errors fail
  immediately with a clear message. The worker re-queues runs the queue lost.
- **Review is the only path into statistics** (see DATABASE.md). Confirming checks for a
  possible duplicate (same type and period within 10 s of game clock, compatible player) and
  offers to link instead.
- **Highlights.** Clips come from confirmed AI plays (verified), hand-made clips (verified) and
  unreviewed AI plays of our team with confidence ≥ 0.6 (unverified, shown as "Unconfirmed"). Player
  reels use verified clips only. Reel exports run on the worker: each item is cut and normalised to
  1280×720 30 fps H.264/AAC, then joined with the concat demuxer. Exports are versioned, so an
  edited reel never serves a stale file as current.
- **Assistant and reports** run a manual tool loop over team-scoped read-only tools (players,
  games, season/player/game stats, notes search, video analysis status, AI events, film
  breakdown). Each tool checks the team. Successful turns store the raw API transcript and replay
  it append-only. A failed turn is stored as a failed answer and never replaced by invented text.
  Chat history stores which provider wrote each turn: a provider replays its own turns exactly
  (Gemini's thought signatures included) and another provider's turns as plain question/answer text,
  so switching providers never breaks a conversation. Video links in answers survive only if a tool returned that exact moment (`groundLinks`). The web
  renders a small markdown subset as React elements (no HTML injection), and only for in-app links.
- **Film breakdown** (player page) is computed from official events and needs no AI.

## Directory structure

```
apps/api/src/
  app.ts            Fastify app factory (used by server and tests)
  server.ts         Entry point: migrate, then listen
  config.ts         Env-var configuration
  db/schema.ts      Drizzle schema (source for migrations)
  db/migrate.ts     Programmatic migrator
  lib/              auth, errors, validation helpers
  routes/           auth, teams, players, games, sync, stats, notes, videos, ai (analysis + review),
                    highlights (clips, reels, export), assistant (chat, reports, film)
  ai/               provider interface, Gemini and Claude providers, analysis pipeline, clips, reel export, chat tools
  video/            storage (local/S3), queue, ffmpeg helpers, processing pipeline, worker
  worker.ts         Standalone video worker entry point
apps/api/migrations SQL migrations generated by drizzle-kit
apps/api/test       Integration tests (real Postgres, schema reset per run)
apps/web/src/
  components/       AppShell, Icon, Logo, Modal, PlayerForm, AiReview, PlayerFilm, Markdown
  pages/            Auth, CreateTeam, Dashboard, Roster, Player, Settings, Games, Live, Stats, Notes,
                    Reports, HoopIQ (library, upload, processing), Video player (+ AI review tab),
                    Highlights + reel editor, Assistant (chat, reports)
  lib/              api client, session/team context, toast, theme
  styles/app.css    Design tokens and components
apps/web/e2e        Playwright tests (desktop, iPad landscape/portrait, iPhone)
packages/shared/src events.ts, stats.ts, minutes.ts, schemas.ts
```

## Design system
Dark by default (`#0B0B0E` background, charcoal cards), optional light theme, one restrained
electric-blue accent (`#2F7BFF`). Tokens live in `styles/app.css`. 44px minimum touch targets,
16px inputs (prevents iOS zoom), safe-area insets, reduced-motion support.
The logo is a vector redraw of the supplied HoopIQ logo (original kept at `assets/brand/hoopiq-logo-original.png`,
master vector `assets/brand/hoopiq-mark.svg`, wordmark set in Exo 2, bundled locally). `npm run icons` regenerates the
PWA/Apple icons from `public/logo-mark.svg`.
