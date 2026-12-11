# HoopIQ — Basketball Tracker

**TRACK. ANALYZE. IMPROVE.**

A basketball statistics, live-game tracking, and video-analysis platform for coaches. One web app
(installable as a PWA) runs on iPad, iPhone, Mac, and Windows, backed by a single database shared by
the **Basketball Tracker** (rosters, live games, stats) and **HoopIQ** (video analysis, reports,
player development).

> **Status: Phase 1 (Foundation) complete.** See [DEVELOPMENT.md](DEVELOPMENT.md) for the full,
> honest checklist of what works, what's tested, and what is not built yet.

## What works today

- Accounts: sign up, sign in, sign out (httpOnly session cookies, argon2 password hashing)
- Teams with seasons and default game settings (quarters/halves, period length, OT, foul limit)
- Roster: add, edit, archive, restore, delete players (with duplicate-jersey protection, and
  deletion blocked once a player has game history)
- Responsive app shell: sidebar on desktop/iPad, bottom navigation on iPhone; dark mode default with light mode
- The statistics engine (points, FG/3P/FT %, turnovers, undo/corrections, minutes from substitutions)
  is built and unit-tested, ready for the live tracker in Phase 2

## Quick start

Requirements: Node 22+, PostgreSQL 14+.

```bash
npm install
cp .env.example .env            # adjust DATABASE_URL if needed
createdb hoopiq                 # once
npm run dev                     # API on :3001 (runs migrations), web on :5173
```

Open http://localhost:5173. On an iPad/iPhone on the same network, open `http://<your-computer-ip>:5173`.

## Tests

```bash
createdb hoopiq_test && createdb hoopiq_e2e   # once
npm test           # unit tests (stats engine) + API integration tests against real Postgres
npm run e2e        # Playwright browser tests on desktop, iPad landscape/portrait, iPhone
npm run typecheck
```

## Documentation

| File | Contents |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | Stack, structure, key design decisions |
| [DATABASE.md](DATABASE.md) | Schema, constraints, statistical-integrity rules |
| [API_SETUP.md](API_SETUP.md) | Environment variables and external services (current and planned) |
| [DEVELOPMENT.md](DEVELOPMENT.md) | Workflow, phase plan, and the development checklist |
