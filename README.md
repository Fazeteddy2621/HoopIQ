# HoopIQ — Basketball Tracker

**TRACK. ANALYZE. IMPROVE.**

A basketball statistics, live-game tracking, and video-analysis platform for coaches. One web app
(installable as a PWA) runs on iPad, iPhone, Mac, and Windows, backed by a single database shared by
the **Basketball Tracker** (rosters, live games, stats) and **HoopIQ** (video analysis, reports,
player development).

> **Status: Phase 3 (season management) complete.** See [DEVELOPMENT.md](DEVELOPMENT.md) for the full,
> honest checklist of what works, what's tested, and what is not built yet.

## What works today

- Accounts: sign up, sign in, sign out (httpOnly session cookies, argon2 password hashing)
- Teams with seasons and default game settings (quarters/halves, period length, OT, foul limit)
- Roster: add, edit, archive, restore, delete players (with duplicate-jersey protection, and
  deletion blocked once a player has game history)
- Responsive app shell: sidebar on desktop/iPad, bottom navigation on iPhone; dark mode default with light mode
- **Game setup**: opponent, date/time, home/away, location, game format (snapshot of team defaults),
  dressed players, up to five starters
- **Live game tracker** (full screen, built for iPad): scoreboard with a running game clock that
  survives refresh, set-clock, periods/halftime/overtime, opponent scoring, score correction,
  team-foul count and foul-out warnings
- One-tap stats per player: 2PT/3PT/FT made and missed, OREB, DREB, AST, STL, BLK, TO (with
  turnover type), fouls, plus a "Team / unknown" line for unattributed events
- **Undo** and **corrections** (edit or remove any play); nothing is ever deleted, every change is logged
- **Substitutions** and on-court lineup, **minutes** computed from subs (manual override per player)
- Play-by-play, live box score, quick notes with categories
- **Offline**: every tap is saved on the device first and synced when a connection returns; a
  reload while offline loads the app and the game from the device. Sync status is always visible,
  and changes that the server refuses (e.g. editing a final game) are held for your decision
- Game end → final box score with period scores, turnover breakdown, notes; corrections to a final
  game require explicit confirmation; games list and dashboard record (W–L, win %, PPG)
- **Statistics**: team analytics (record, win %, points for/against, rebounds, assists, turnovers,
  steals, blocks, FG/3P/FT % with makes-attempts), points-by-game trend chart, sortable player
  leaderboard (per game or totals), scoring by period, turnovers by type and player, player-vs-player
  and game-vs-game comparison; filter by season or all seasons
- **Player profiles**: season line, scoring trend, game-by-game log, coaching notes
- **Game history**: edit a game's details (opponent, date, location) offline-safe, add game notes
- **Notes**: search (word and partial text), filter by category, player, game and date; create
  (works offline), edit (conflict-checked), delete
- **Reports** (print or Save as PDF, HoopIQ-branded): team season report (incl. quarter and
  turnover reports), team game report, player season report, player game report
- **CSV exports**: season stats, turnovers, box score, player game log, notes
- Dashboard: team averages, recent player performances, recent notes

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
npm test           # unit tests (stats, clock, minutes) + API integration tests against real Postgres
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
