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
3. **Season management** ✅: game history, profiles, notes, analytics, CSV/PDF export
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

### Phase 4+ — not started
All HoopIQ video and AI features, development centers. The HoopIQ navigation entry will appear when
video upload works.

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
