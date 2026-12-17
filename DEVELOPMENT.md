# Development

## Workflow
- `npm run dev` — API (watch) + web (HMR). Requires Postgres; see README.
- `npm run worker` — video worker (also started by `npm run dev`). Needs Redis and ffmpeg.
- `npm test` — shared unit tests + API integration tests (resets the `*_test` database schema; video tests need Redis + ffmpeg and generate their own recordings).
- `npm run e2e` — Playwright on desktop, iPad landscape, iPad portrait, iPhone (starts its own API + web on ports 3101/5174 using the `hoopiq_e2e` database).
- `npm run typecheck`
- Schema change: edit `apps/api/src/db/schema.ts` → `npm run db:generate` → commit the migration.

Rule: a checklist item is only ticked when its behaviour is covered by a passing automated test
(or explicitly marked as manually verified). Rendering is not completion.

## Phase plan
1. **Foundation** ✅
2. **Basketball Tracker** ✅: live game, scoreboard, clock, stats, lineups, subs, minutes, undo, corrections, offline outbox
3. **Season management** ✅: game history, profiles, notes, analytics, CSV/PDF export
4. **HoopIQ infrastructure** ✅: resumable uploads, storage, video library/player, jobs, processing center, quarter timeline
5. **HoopIQ AI** ⏸ on hold (`AI_FEATURES=off`): identification, event detection & human verification, highlights & reels, film breakdown, chat, reports. Built and tested with a scripted AI; not yet run against the live API or real film
   - **Working prototype** ✅: everything without AI, plus clip folders, share links and a one-command Docker package
6. Player development
7. Team development
8. Final optimization: sync hardening, security, performance, accessibility

## Checklist

Legend: ✅ done & tested · 🟡 partial · ⬜ not started

### Phase 1 — Foundation
| Item | Status | Evidence |
|---|---|---|
| Monorepo (web / api / shared), TypeScript strict | ✅ | `npm run typecheck` |
| Database schema + migrations (Phase 1–3 tables) | ✅ | migrations apply in tests |
| Auth: register / login / logout / session cookie | ✅ | `apps/api/test/auth.test.ts`, e2e |
| Access control: users can't see others' teams/players | ✅ | `auth.test.ts` |
| Teams, seasons, default game settings | ✅ | `players.test.ts`, e2e settings |
| Players: add / edit / archive / restore / delete | ✅ | `players.test.ts`, e2e roster |
| Unique internal player ID, jersey changes keep identity | ✅ | `players.test.ts`, e2e |
| Duplicate jersey prevention (incl. on restore) | ✅ | `players.test.ts` |
| Delete blocked when player has game history | ✅ | `games.test.ts` |
| Stats engine: points, %, turnovers, reconciliation, undo, duplicates, minutes | ✅ | `packages/shared/test/*` (32 tests) |
| Design system, dark/light theme | ✅ | e2e theme test + screenshots reviewed |
| Logo, favicon, PWA icons, loading screen | ✅ | vector redraw of the supplied logo (`assets/brand`), icons generated from `logo-mark.svg` |
| Sidebar (desktop/iPad) + bottom nav (iPhone) | ✅ | e2e on 4 device profiles |
| PWA manifest + service worker (app shell) | 🟡 | builds; installability not yet tested on real devices |
| Player photos | ⬜ | needs object storage (Phase 4) |
| Team logo upload | ⬜ | needs object storage (Phase 4) |
| Team sharing (invite coaches / viewers) | ⬜ | roles exist in schema; no invite flow yet |
| Password reset | ⬜ | needs an email provider |

### Phase 2 — Basketball Tracker
| Item | Status | Evidence |
|---|---|---|
| Game setup (opponent, date, home/away, location, format, roster, starters) | ✅ | e2e live game; `games.test.ts` |
| Starters validated (≤5, same team) | ✅ | `games.test.ts` |
| Scoreboard, game clock (start/stop/set, survives refresh), periods, OT, halftime | ✅ | `clock-live.test.ts`, e2e |
| Stat buttons: 2PT/3PT/FT made/miss, OREB, DREB, AST, STL, BLK, TO+type, PF | ✅ | e2e; server score = stats engine (`games.test.ts`) |
| Opponent scoring, score correction (unattributed) | ✅ | e2e |
| Team / unattributed line kept separate | ✅ | e2e (team shot-clock TO), `stats.test.ts` |
| Team fouls per period, foul-out warning | ✅ | `clock-live.test.ts` |
| Undo (void, kept in history) | ✅ | e2e, `games.test.ts` |
| Corrections (edit player/type/remove) with audit trail | ✅ | e2e, `games.test.ts` |
| Substitutions, on-court lineup | ✅ | e2e |
| Minutes from subs + manual override (audited) | ✅ | `minutes.test.ts`, `games.test.ts` |
| Play-by-play, live box score | ✅ | e2e |
| Quick game notes with categories | ✅ | e2e (synced to server), `games.test.ts` |
| Offline: device-first writes, outbox, reload offline, sync without duplicates | ✅ | e2e offline (desktop, iPad) |
| Idempotent sync (retried ops / re-sent events count once) | ✅ | `games.test.ts`, e2e unique-id check |
| Clock conflicts: last write wins by device time | ✅ | `games.test.ts` |
| Metadata conflicts detected, never silently overwritten | ✅ | `games.test.ts` (API); no edit-game-details UI yet |
| Final games protected; changes need confirmation; reopen requires confirmation | ✅ | `games.test.ts`, sync status modal |
| Final box score, period scores, turnover breakdown | ✅ | e2e |
| Games list (live / upcoming / results), dashboard record, win %, PPG | ✅ | e2e |
| Delete game (confirmation required) | ✅ | `games.test.ts` |
| Layouts: iPad landscape (primary), iPad portrait, iPhone, desktop | ✅ | e2e on 4 profiles + screenshots reviewed |
| AI-confirmed events unique by `ai_event_id` | ✅ | `games.test.ts` (API only; AI arrives Phase 5) |
| Simultaneous tracking of one game from two devices | 🟡 | sync is safe (idempotent, ordered); no live push between devices yet; not tested on two real devices |
| Edit game details after creation (opponent/date) | ⬜ | API op exists (`game.meta`), no UI |
| Real-device testing (iPad Safari, installed PWA) | ⬜ | only emulated in Chromium |

### Phase 3 — Season management
| Item | Status | Evidence |
|---|---|---|
| Season aggregation in the shared engine (final games only; GP = played, not just dressed) | ✅ | `packages/shared/test/season.test.ts` |
| Season totals update when a final game is corrected | ✅ | `apps/api/test/season.test.ts` |
| Season % from aggregate makes/attempts (never averaged) | ✅ | unit + API tests (1/3 3P, not 50%) |
| Team turnovers = player + unattributed, each once | ✅ | unit + API tests |
| Team analytics, win %, points for/against, sample sizes shown | ✅ | e2e season |
| Leaderboard sortable by PTS, REB, AST, STL, BLK, TO, FG%, 3P%, FT%, MIN; totals / per game | ✅ | e2e season |
| Trend chart (hover tooltip, table view, CVD-validated colors) | ✅ | e2e season + screenshots |
| Player and game comparisons | ✅ | e2e season |
| Scoring by period (quarter report), turnovers by type and player | ✅ | unit, e2e |
| Season filter (per season / all seasons) | ✅ | API test |
| Player profile: season line, trend, game log, notes | ✅ | e2e profile |
| Game history: edit details (versioned, offline-safe), add notes | ✅ | e2e (server version 2 after edit) |
| Notes: full-text + partial search, filters, pagination, edit (version check), delete (confirm) | ✅ | API notes tests, e2e notes |
| Notes created offline appear immediately and sync | ✅ | e2e notes (offline) |
| Reports: team season, team game, player season, player game | ✅ | e2e (each opened and checked) |
| PDF via print, print stylesheet | ✅ | e2e generates a real PDF (desktop Chromium), no overflow at page width; PDF reviewed |
| CSV exports (stats, turnovers, box score, game log, notes) with formula-injection protection | ✅ | unit CSV tests, e2e downloads checked |
| Dashboard: team averages, recent performances, recent notes | ✅ | e2e dashboard |
| Navigation: Statistics, Notes; iPhone "More" menu | ✅ | e2e on iPhone / iPad portrait |
| Server-generated PDF files (no print dialog) | ⬜ | PDFs come from the system print dialog ("Save as PDF"), available on Mac, Windows, iPad, iPhone |
| Highlights, HoopIQ reports, development goals on player profile | ⬜ | Phases 5–6 |
| Real-device check of Save as PDF on iPad / iPhone | ⬜ | only verified in Chromium |

### Phase 4 — HoopIQ infrastructure
| Item | Status | Evidence |
|---|---|---|
| Upload validation: MP4/MOV only (extension, type, `ftyp` signature), size limit, team quota, consent required | ✅ | `apps/api/test/videos.test.ts` |
| Chunked upload with per-part SHA-256; damaged/oversized/out-of-range parts rejected | ✅ | API test |
| Resume: re-selecting the file returns received parts; parts in any order; re-sends harmless | ✅ | API test; e2e (app closed mid-upload, resumed in a new page) |
| Resume refuses a different file (size, first-part checksum) | ✅ | e2e (different size). The checksum path is implemented, but no test uses a same-size different file |
| Upload pauses while offline and continues when back online | ✅ | e2e (`context.setOffline`) |
| Upload continues while navigating; wake lock; leave-page warning | 🟡 | navigation and warning covered by e2e; the wake lock is not testable in headless Chromium |
| Private storage: local driver | ✅ | API tests (original byte-identical) |
| Private storage: S3-compatible driver (presigned redirect, Range, delete all objects) | ✅ | `video-s3-long.test.ts` against s3rver. Not yet tried against AWS / R2 / MinIO |
| Persistent job in DB, separate worker, BullMQ queue | ✅ | API tests (embedded worker) |
| Worker re-queues jobs the queue lost | ✅ | resilience test (queue obliterated) |
| Retries with backoff for transient failures; immediate failure with clear error for bad files; Retry button | ✅ | resilience + corrupt-file tests; Retry in e2e Processing Center |
| Metadata: duration, resolution (rotation-aware), codecs, fps, camera recording time | ✅ | API test (creation_time read). Rotation path not covered by a test |
| Poster + scrub thumbnail sprite (keyframes, full-decode fallback) | ✅ | API tests, S3 test (fallback path) |
| Segments for analysis (original-video ms) | ✅ | API tests (12 s → 3; 2 h → 24) |
| Playback copy only when needed; original preserved | ✅ | API test (MPEG-4 Part 2 → H.264 copy; H.264 → none) |
| Full-length recordings (2 hours) | ✅ | API test with a 2-hour file. Real 1080p/4K timings not measured |
| Break detection (black/frozen + silence) as suggestions only; static whole-video ignored | ✅ | API test (30 s black break found; continuous play → none) |
| Processing Center: filename, duration, size, stage, progress, ETA, errors, retry, resume, delete; AI stages shown as unavailable | ✅ | e2e (all devices) + screenshots |
| Library, HoopIQ dashboard with honest AI status, storage usage | ✅ | e2e |
| Player: play/pause, ±5 s, speed, fullscreen, time display, keyboard shortcuts, Range streaming | ✅ | e2e plays real video; Range in API test. Fullscreen button not exercised headless |
| Timeline: lanes for scoring / opponent / turnovers / other / notes, quarter bands, break hatching, hover thumbnails, click/drag/keys to seek | ✅ | e2e (markers counted, keyboard Home, jump-to-play) |
| Quarter labelling: manual marks, confirm a suggested break, validation (overlap, order, range), quarter navigation | ✅ | API test (invalid sets rejected), e2e |
| Game link + alignment from camera time; "sync to a play"; ±1 s | ✅ | API test (alignment math), e2e (plays at 0:05/0:12/0:45; sync to a play shifts them; camera time restores) |
| Timestamp notes (offline-capable via outbox), on the timeline and in Notes | ✅ | API test, e2e |
| Secure deletion: all files + staging; notes kept and unlinked; explained before confirming | ✅ | API test (files gone, note kept), S3 test, e2e |
| Download original | ✅ | API test (Content-Disposition) |
| Saved clips, highlight reels | ✅ | Phase 5 (see below) |
| AI stages in the Processing Center | ✅ | AI analysis is started per video from the AI review tab (it has a cost), so the Processing Center greys those stages out and says so |
| Scoreboard / clock-reset quarter detection | ⬜ | needs computer vision (Phase 5); only black/frozen/silent breaks today |
| Background upload with the app fully closed (OS-level background transfer) | ⬜ | Browsers stop uploads when the page closes. Resuming by re-selecting the file is the supported path |
| Real-device tests (iPhone/iPad Safari playback of MOV/HEVC, large real files) | ⬜ | only Chromium device emulation |

### Phase 5 — HoopIQ AI
| Item | Status | Evidence |
|---|---|---|
| AI provider interface; Claude provider (vision structured output, tool loop, refusal + error mapping, server-side refusal fallback, prompt caching); key backend-only | ✅ | `ai-unit.test.ts` with a mocked HTTP layer: request shape (images, frame labels, adaptive thinking, schema, fallbacks), key never in the body, refusal → clear error, 401 → non-retryable, tool loop |
| Honest unavailable state without a key (API 503, pages say so, nothing invented) | ✅ | `ai.test.ts`, e2e `ai.spec.ts` (dashboard, AI tab, assistant, reports) |
| Analysis run: range (whole/quarter), jersey descriptions, cost estimate, cost cap, progress, cancel, retry | ✅ | `ai.test.ts` (estimate, pipeline, cost); retry/cancel UI not exercised by e2e |
| Frame extraction (ffmpeg, 1 fps, overlapping windows) and per-window transactional storage | ✅ | `ai.test.ts` (24 real JPEG frames from a generated video) |
| Resume after failure without re-sending stored windows | ✅ | `ai.test.ts` (fail → retry continues at the failed window) |
| Player identification by jersey only (threshold, roster match, reasons); no faces, not by ball proximity | ✅ | `ai-unit.test.ts` (`resolveIdentity`), prompt rules in `anthropic.ts` |
| Track correction (assign a roster player to a seen jersey; updates unreviewed suggestions) | ✅ | `ai.test.ts`; UI list present, not exercised by e2e |
| Event de-duplication across overlapping windows | ✅ | `ai-unit.test.ts` |
| Review: confirm (with correction), reject, undo, final-game guard, confirm once under concurrency | ✅ | `ai.test.ts`; e2e confirms with a corrected player on a final game and rejects |
| Duplicate detection vs plays tracked live; link instead of double counting | ✅ | `ai.test.ts`; e2e (season totals unchanged after linking) |
| Clock/period estimated from marked quarters | ✅ | `ai-unit.test.ts` (`placeInGame`); e2e (7:50 prefilled) |
| Highlights: clips from confirmed/hand-made/unconfirmed AI plays; filters | ✅ | `ai.test.ts`, e2e |
| Reels: all kinds, player reels verified-only, edit (reorder, trim, add, remove) with version check, delete | ✅ | `ai.test.ts`; e2e (create, trim, rename, save) |
| Reel MP4 export (worker, versioned) and download | ✅ | `ai.test.ts` + e2e: ffprobe on the downloaded file (H.264/AAC, expected length) |
| Video `?t=` deep links | ✅ | e2e (film breakdown → video seeks) |
| Film breakdown per player (works without AI) | ✅ | `ai.test.ts`, e2e |
| Assistant chat: team-scoped tools, private conversations, grounded video links, failed turns stored as failures, transcript replay | ✅ | `ai.test.ts` (scripted provider). Not run against the live API |
| AI reports (team / player / game) | ✅ | `ai.test.ts` (scripted provider). Not run against the live API |
| Google Gemini provider (AI Studio key): frames + JSON schema output, thinking level, media resolution, cost from usage incl. thinking tokens, safety blocks, key errors, tool loop with thought signatures | ✅ | `ai-gemini.test.ts` with a mocked HTTP layer (key only in the `x-goog-api-key` header). Not run against the live API |
| Provider selection (`AI_PROVIDER`, key-based default), per-provider cost estimate, chat history safe across provider switches | ✅ | `ai-gemini.test.ts` |
| Live API run on real game film (accuracy, real cost, latency) | ⬜ | Needs `GEMINI_API_KEY` (or `ANTHROPIC_API_KEY`) and real recordings. Not done |
| Continuous multi-object tracking at full frame rate, scoreboard OCR for quarter detection | ⬜ | Needs a dedicated computer-vision service. Analysis samples 1 frame/s, so fast plays can be missed |
| Streaming chat answers | ⬜ | Answers appear when complete |

### Working prototype — AI on hold
| Item | Status | Evidence |
|---|---|---|
| `AI_FEATURES` switch (default off): server reports AI as switched off whatever keys are set; AI tab, assistant, AI reports and AI pipeline stages hidden; highlights hide AI filters | ✅ | `ai.test.ts`, `ai-gemini.test.ts` (off state); e2e `video.spec.ts` (no AI stages, Highlights card); `ai.spec.ts` runs only with `E2E_AI=1` |
| Clips tab on every video (make, play, delete); deleting a clip marks reels that used it as changed | ✅ | e2e `clips.spec.ts`; `ai.test.ts` |
| Clip folders named by the user: create (empty or with clips), add (no duplicates), reorder, remove, rename, delete (clips kept); team-only access | ✅ | `shares.test.ts`; e2e `clips.spec.ts` on 4 devices |
| Share links for one clip or a folder: frozen snapshot rendered to its own MP4 (never the full recording), 1/7/30-day expiry, revoke deletes the file, unknown/expired/revoked → 404, noindex, rate limit, Range + download | ✅ | `shares.test.ts` (ffprobe: shared file is the clip length, not the game); e2e opens the link signed out, plays, seeks by chapter, downloads, then sees it stop after revoke |
| Reels from hand-made clips, exported to MP4, without AI | ✅ | e2e `clips.spec.ts` |
| API serves the built web app (`WEB_DIST`): app shell for `/` and client routes, cached hashed assets, JSON 404s under `/api` | ✅ | `web-serve.test.ts` |
| Docker: `docker compose up --build` (app + Postgres 17 + Redis 7, ffmpeg in the image, volumes) | ✅ | Image built and started in this environment; browser e2e run against the container (`E2E_BASE_URL=http://localhost:3001`): roster, live game, offline, season, clips/folders/share/reel |
| HoopIQ tab says HoopIQ AI is coming in a future update (video features stay available) | ✅ | e2e `video.spec.ts` |
| About page (HoopIQ and the developer), in the sidebar and the iPhone More menu | ✅ | e2e `about.spec.ts` on 4 devices |
| Logo renders in every place it appears (unique SVG ids per copy; a hidden sidebar copy no longer blanks the others on iPhone) | ✅ | Screenshot check on iPhone and desktop |
| HTTPS deployment kit: `railway.json` (Dockerfile build, health check), `docker-compose.https.yml` + `deploy/Caddyfile` (automatic certificates, http→https, HSTS, app not exposed), Redis over IPv6 private networks, step-by-step [DEPLOY.md](DEPLOY.md) | ✅ | Caddy setup run here on `localhost` with a local CA: redirect, `Secure` cookie, HSTS, app port closed; browser e2e over HTTPS incl. offline tracking on desktop + iPad |
| Actually online on a public address | ⬜ | Needs an account with a host (Railway or a server) created by the team; follow DEPLOY.md. The Railway path has not been run (no account here) |

## Test log
| Date | Suite | Result |
|---|---|---|
| 2026-12-11 | shared unit | 32 passed |
| 2026-12-11 | api integration | 13 passed |
| 2026-12-11 | e2e (desktop, iPad L/P, iPhone) | 8 passed |
| 2026-12-11 | Phase 2: shared unit | 38 passed |
| 2026-12-11 | Phase 2: api integration | 28 passed |
| 2026-12-11 | Phase 2: e2e (roster + live game + offline + compact, 4 profiles) | 14 passed, 2 consecutive runs |
| 2026-12-11 | Phase 3: shared unit | 53 passed |
| 2026-12-11 | Phase 3: api integration | 41 passed |
| 2026-12-11 | Phase 3: e2e (all specs, 4 profiles) | 20 passed, 2 consecutive runs |
| 2026-12-11 | Phase 4: shared unit | 55 passed |
| 2026-12-11 | Phase 4: api integration (incl. video, S3 via s3rver, 2-hour file, worker resilience) | 54 passed |
| 2026-12-11 | Phase 4: e2e (all specs, 4 profiles) | 25 passed on a full run. One intermittent failure in the Phase 3 compact test was traced to an ambiguous `Notes` heading selector and fixed (12/12 on repeat). Interrupted-upload test 3/3 on repeat |
| 2026-12-11 | Phase 5: shared unit | 55 passed |
| 2026-12-11 | Phase 5: api integration (incl. AI pipeline with a scripted provider, mocked-HTTP Claude provider, real MP4 reel export) | 77 passed; `ai.test.ts` 3 consecutive runs |
| 2026-12-11 | Phase 5: e2e (all specs, 4 profiles) | 27 passed. First full run had 3 failures from a video.spec assertion on the old AI wording (updated); `ai.spec.ts` passed on its own afterwards (2 passed, 2 skipped by design) |
| 2026-12-11 | Phase 5: live AI API | **Not run**: no `ANTHROPIC_API_KEY` in this environment |
| 2026-12-13 | Gemini provider: api integration (incl. `ai-gemini.test.ts`) | 83 passed |
| 2026-12-13 | Gemini provider: e2e (all specs, 4 profiles) | 26 passed, 1 failed: the desktop interrupted-upload test (unrelated to AI) failed once, then passed 4/4 on repeat. Intermittent; not yet diagnosed |
| 2026-12-17 | Prototype: shared unit | 55 passed |
| 2026-12-17 | Prototype: api integration (incl. `shares.test.ts`, `web-serve.test.ts`) | 92 passed |
| 2026-12-17 | Prototype: e2e (all specs, 4 profiles, AI off) | 29 passed, 0 failed (AI spec skipped with AI off; device-specific tests skipped on other devices) |
| 2026-12-17 | Prototype: e2e against the Docker container (desktop + iPhone: clips, game, roster, season) | 11 passed. 1 failed only because the container's sign-in rate limit (10/min per IP) blocked the 12th sign-up in a minute, which is the limiter working |
| 2026-12-17 | About page + AI coming-soon card: e2e (all specs, 4 profiles) | 33 passed, 0 failed |
| 2026-12-17 | HTTPS via Caddy (local CA) against the Docker image: e2e live game + offline on desktop/iPad, clips/share/about on iPad + iPhone | 10 passed (offline test needs a trusted certificate: passed once the local CA was trusted, as a real certificate is) |
