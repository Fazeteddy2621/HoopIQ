# Development

## Workflow
- `npm run dev` — API (watch) + web (HMR). Requires Postgres; see README.
- `npm test` — shared unit tests + API integration tests (resets the `*_test` database schema).
- `npm run e2e` — Playwright on desktop, iPad landscape, iPad portrait, iPhone (starts its own API + web on ports 3101/5174 using the `hoopiq_e2e` database).
- `npm run typecheck`
- Schema change: edit `apps/api/src/db/schema.ts` → `npm run db:generate` → commit the migration.

Rule: a checklist item is only ticked when its behaviour is covered by a passing automated test
(or explicitly marked as manually verified). Rendering is not completion.

## Phase plan
1. **Foundation** ✅
2. **Basketball Tracker** ✅: live game, scoreboard, clock, stats, lineups, subs, minutes, undo, corrections, offline outbox
3. Season management: game history, profiles, notes, analytics, CSV/PDF export
4. HoopIQ infrastructure: resumable uploads, storage, video library/player, jobs, processing center, quarter timeline
5. HoopIQ AI: identification, tracking, event detection & verification, highlights, chat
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

### Phase 3+ — not started
Player/season profiles with game logs, notes browser, season analytics, exports, all HoopIQ video
and AI features, development centers. Navigation entries for Statistics, Notes, and HoopIQ will
appear as each is delivered.

## Test log
| Date | Suite | Result |
|---|---|---|
| 2026-12-11 | shared unit | 32 passed |
| 2026-12-11 | api integration | 13 passed |
| 2026-12-11 | e2e (desktop, iPad L/P, iPhone) | 8 passed |
| 2026-12-11 | Phase 2: shared unit | 38 passed |
| 2026-12-11 | Phase 2: api integration | 28 passed |
| 2026-12-11 | Phase 2: e2e (roster + live game + offline + compact, 4 profiles) | 14 passed, 2 consecutive runs |
