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
2. Basketball Tracker: live game, scoreboard, clock, stats, lineups, subs, minutes, undo, corrections, offline outbox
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
| Delete blocked when player has game history | 🟡 | logic implemented; test arrives with games (Phase 2) |
| Stats engine: points, %, turnovers, reconciliation, undo, duplicates, minutes | ✅ | `packages/shared/test/*` (32 tests) |
| Design system, dark/light theme | ✅ | e2e theme test + screenshots reviewed |
| Logo, favicon, PWA icons, loading screen | ✅ | vector redraw of the supplied logo (`assets/brand`), icons generated from `logo-mark.svg` |
| Sidebar (desktop/iPad) + bottom nav (iPhone) | ✅ | e2e on 4 device profiles |
| PWA manifest + service worker (app shell) | 🟡 | builds; installability not yet tested on real devices |
| Player photos | ⬜ | needs object storage (Phase 4) |
| Team logo upload | ⬜ | needs object storage (Phase 4) |
| Team sharing (invite coaches / viewers) | ⬜ | roles exist in schema; no invite flow yet |
| Password reset | ⬜ | needs an email provider |

### Phase 2+ — not started
Live game tracker, lineups/subs/minutes UI, game history, notes UI, season analytics, exports,
all HoopIQ video and AI features, development centers, offline sync. Navigation entries for
Live Game, Games, Statistics, Notes, and HoopIQ will appear as each is delivered.

## Test log
| Date | Suite | Result |
|---|---|---|
| 2026-12-11 | shared unit | 32 passed |
| 2026-12-11 | api integration | 13 passed |
| 2026-12-11 | e2e (desktop, iPad L/P, iPhone) | 8 passed |
