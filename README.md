# HoopIQ — Basketball Tracker

**TRACK. ANALYZE. IMPROVE.**

A basketball statistics, live-game tracking, and video-analysis platform for coaches. One web app
(installable as a PWA) runs on iPad, iPhone, Mac, and Windows, backed by a single database shared by
the **Basketball Tracker** (rosters, live games, stats) and **HoopIQ** (video analysis, reports,
player development).

> **Status: working prototype, AI on hold.** Stat tracking, season stats, reports, video upload and
> playback, clips, folders, share links and reels all work without any AI service. The HoopIQ AI
> features (play detection, assistant, AI reports) are built but switched off (`AI_FEATURES=off`)
> until a later update; they have not been run against a live AI service. See
> [DEVELOPMENT.md](DEVELOPMENT.md) for the full checklist of what works, what is tested, and what is not built yet.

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
- **About** page (sidebar, or More on iPhone): about HoopIQ and its developer
- **HoopIQ video** (Phase 4):
  - Upload full-game MP4/MOV recordings of any length (configurable limit, 32 GB by default).
    Files go up in checksummed parts with automatic retry. Uploads pause while offline and continue
    when the connection returns. After closing the app, choose the same file again to continue
    where it stopped.
  - Uploading requires confirming permission to store the footage, because recordings can show
    minors. Videos are private to the team and never public.
  - Background processing (separate worker, persistent job status) stores the original untouched
    and reads its metadata (duration, resolution, codec, recording time). It also creates a poster
    and scrub thumbnails, divides the recording into analysis segments, makes a browser playback
    copy only when the original won't play, and finds possible quarter breaks (black/frozen picture,
    silence). Failures retry automatically with clear errors and a Retry button.
  - **Processing Center**: filename, duration, size, stage, progress, time remaining, errors, retry,
    resume and delete.
  - **Library and player**: play/pause, ±5 s, speeds from 0.25× to 2×, fullscreen, timestamps,
    keyboard shortcuts, and quarter navigation. A game timeline has a lane for our scoring, opponent
    scoring, turnovers, other plays and notes, with thumbnail previews on hover; click any play to jump to it.
  - **Quarters** are only ever set by the coach, either by hand or by confirming a suggested break.
    Nothing is invented.
  - **Game sync**: link a tracked game and its plays land on the video using the camera's start time.
    Adjust by matching one play, then fine-tune by ±1 s.
  - **Timestamp notes** on the video (they also appear in Notes), download of the original, and
    secure deletion that removes every file but keeps your notes.
- **HoopIQ AI** (Phase 5, **on hold**; the HoopIQ tab says it is coming in a future update: hidden unless `AI_FEATURES=on`, and then needs a Google Gemini or Claude API key, see [API_SETUP.md](API_SETUP.md)):
  - **AI review tab** on each video: pick the whole video or one quarter, describe both teams'
    jerseys, and see a cost estimate before starting. Progress, cost so far, retry from where it
    stopped, and cancel are shown while it runs.
  - The AI **suggests** plays with a confidence and a jersey-based player suggestion. Players
    are matched only by a legible jersey number on the roster, with no faces, and the reason is
    shown when a player is not identified. Each suggestion plays from a few seconds before.
    Confirm it (correcting the player, play, turnover type, period or clock), link it to a play
    already tracked live (no double count), reject it, or undo. **Only confirmed plays reach the
    box score**, and a final game needs explicit confirmation.
  - "Players seen" list to assign an unidentified jersey to a roster player.
- **Clips** (no AI): on a video's **Clips** tab, pause on a play and save the seconds around it
  with a title, category and (optionally) a player. Delete a clip and any reel that used it is
  marked as changed.
- **Folders**: group clips into folders you name ("Press break", "For families"). Add from any
  clip, reorder, remove, rename, delete (the clips are kept).
- **Share links**: share one clip or a whole folder with people who have no account. The server
  renders a separate video of just those clips, so the full game recording is never shared. Links
  expire after 1, 7 or 30 days, can be turned off at any time (the shared video is deleted), and
  the page tells search engines not to index it. Copy, use the device's share sheet, or download.
- **Reels**: best, offense, defense, hustle, complete game, last 5/10 games, season or custom, for a
  player (confirmed clips only) or the team. Reorder, trim, add or remove clips, preview, then
  **export a real MP4** and download it.
- **Film breakdown** on each player page: shooting (makes/attempts), defense and turnovers from
  official stats, each play linked to its moment on video. Works without AI.
- **Assistant** (needs AI): private chat about your team that answers from official stats, notes
  and confirmed plays through tools, with links to video moments it actually found. Failed answers
  are shown as failed, never invented. **AI reports** for a team, a player or a game.

## Run the prototype (Docker, one command)

Requirements: Docker with Compose.

```bash
docker compose up --build
```

Open http://localhost:3001, create an account and a team. From an iPad or iPhone on the same
network, open `http://<your-computer-ip>:3001`. The database, Redis and the uploaded videos are kept
in Docker volumes, so they survive restarts (`docker compose down -v` deletes them).

**Put it online with HTTPS** (works anywhere, offline tracking on iPhone/iPad, share links for
anyone): follow [DEPLOY.md](DEPLOY.md). It covers Railway (easiest) or your own server with
automatic certificates.

## Develop (without Docker)

Requirements: Node 22+, PostgreSQL 14+, Redis 6+ and ffmpeg/ffprobe (for video).

```bash
npm install
cp .env.example .env            # adjust DATABASE_URL if needed
createdb hoopiq                 # once
npm run dev                     # API on :3001 (runs migrations), video worker, web on :5173
```

Open http://localhost:5173. On an iPad/iPhone on the same network, open `http://<your-computer-ip>:5173`.

## Tests

```bash
createdb hoopiq_test && createdb hoopiq_e2e   # once
npm test           # unit tests + API integration tests (real Postgres, Redis, ffmpeg; includes S3 via s3rver and a 2-hour video)
npm run e2e        # Playwright browser tests on desktop, iPad landscape/portrait, iPhone
npm run typecheck
```

## Documentation

| File | Contents |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | Stack, structure, key design decisions |
| [DATABASE.md](DATABASE.md) | Schema, constraints, statistical-integrity rules |
| [DEPLOY.md](DEPLOY.md) | Putting HoopIQ online with HTTPS (Railway or your own server) |
| [API_SETUP.md](API_SETUP.md) | Environment variables, deployment, external services, AI cost estimates and limitations |
| [DEVELOPMENT.md](DEVELOPMENT.md) | Workflow, phase plan, and the development checklist |
