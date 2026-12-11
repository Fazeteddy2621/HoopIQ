# API & Service Setup

All secrets are backend environment variables (see `.env.example`). Nothing secret is ever
bundled into the web app.

## Required now

| Service | Variable | Notes |
|---|---|---|
| PostgreSQL 14+ | `DATABASE_URL` | Migrations run on API and worker start |
| Redis 6+ (video only) | `REDIS_URL` (default `redis://localhost:6379`), `QUEUE_PREFIX` | BullMQ job queue. Job **status** lives in Postgres; if Redis loses its data, the worker re-queues unfinished jobs on start |
| ffmpeg + ffprobe 5+ (video only) | `FFMPEG_PATH`, `FFPROBE_PATH` (default: on `PATH`) | Installed on the worker host. Needs libx264 for playback copies |

The live tracker and statistics need only Postgres. Without Redis, uploads still complete and their
jobs are saved as *Queued*; processing starts when the worker can reach Redis.

## Video storage and processing (Phase 4)

Run the worker as its own process: `npm run worker`. It needs the same `DATABASE_URL`, `REDIS_URL`
and `VIDEO_DIR` as the API. For a single-box setup you can set `VIDEO_WORKER=embedded` to run it
inside the API process instead.

| Variable | Default | Purpose |
|---|---|---|
| `STORAGE_DRIVER` | `local` | `local` (files under `VIDEO_DIR/objects`) or `s3` |
| `VIDEO_DIR` | `<repo>/data/videos` | Local storage root **and** the staging area for upload parts (always local disk; API and worker must share it) |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | — | Any S3-compatible store (AWS S3, Cloudflare R2, MinIO). Keep the bucket **private** (block public access): the API checks team access, then redirects to a 1-hour presigned URL |
| `MAX_VIDEO_BYTES` | 32 GiB | Largest single upload |
| `TEAM_STORAGE_QUOTA_BYTES` | 500 GiB | Total video storage per team |
| `UPLOAD_PART_BYTES` | 8 MiB | Upload part size (max 10,000 parts per file) |
| `VIDEO_WORKER` | `separate` | `separate` or `embedded` |
| `WORKER_CONCURRENCY` | 1 | Videos processed at once per worker |
| `VIDEO_PROXY` | `auto` | `auto`: make an H.264 playback copy only when browsers can't play the original (e.g. HEVC, MPEG-4 Part 2). `always` / `never` |
| `BREAK_MIN_SECONDS` | 20 | Shortest black/frozen stretch suggested as a possible quarter break |
| `SEGMENT_SECONDS` | 300 | Analysis segment length |

**Resource expectations (what has been measured).** Thumbnails and break detection read keyframes
only, and H.264 originals are never re-encoded. In the test suite a 2-hour recording (tiny
resolution) processed end to end in about 4 seconds, and a 60-second 640×360 clip in about
2 seconds. Processing times for real 1080p/4K full-game files have **not been measured yet**. The
storing pass copies the whole file once (disk-bound), and break detection decodes every keyframe.
A playback copy (non-H.264 originals such as HEVC) re-encodes the entire recording and is the
CPU-heavy case. Storage cost is whatever your provider charges for the bytes you keep (originals
plus small thumbnails, plus playback copies when made).

**Deployment notes.** Put a reverse proxy in front with a request-body limit of at least
`UPLOAD_PART_BYTES` plus 1 KB and HTTPS. Back up the Postgres database and the storage bucket or
`VIDEO_DIR/objects` together. Deleting a video removes its original, thumbnails, playback copy and
staged parts immediately.

## AI analysis, assistant and reports (Phase 5)

AI is **optional**. Without a key the server reports AI as unavailable. The pages say so, every AI
endpoint returns `503 ai_unavailable`, and nothing is made up. Statistics, notes, film breakdowns,
hand-made clips and highlight reels all work without AI.

| Variable | Default | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | — | Claude API key (from the Claude Console). **Backend only**: it is read by the API and the worker, never sent to the browser. Setting it turns AI on |
| `AI_PROVIDER` | `anthropic` if a key is set, else `none` | Set `none` to switch AI off while keeping the key |
| `AI_MODEL` | the current Claude Opus model | Model used for video analysis, chat and reports |
| `AI_VISION_EFFORT`, `AI_CHAT_EFFORT` | `medium` | Reasoning effort (`low`…`max`). Higher = slower, more tokens |
| `AI_FRAME_FPS` | 1 | Frames sampled per second of video |
| `AI_FRAME_WIDTH` | 768 | Frames are scaled to this width (JPEG) before sending |
| `AI_WINDOW_FRAMES`, `AI_WINDOW_OVERLAP` | 10, 2 | Frames per request, and frames shared by consecutive requests (plays on a boundary are seen twice and de-duplicated) |
| `AI_IDENTITY_THRESHOLD` | 0.8 | Minimum jersey-read confidence before a player is *suggested* |
| `AI_INPUT_PRICE_PER_MTOK`, `AI_OUTPUT_PRICE_PER_MTOK` | 4, 20 | USD per million tokens, used for estimates and the running cost. Update if your pricing differs |
| `AI_MAX_RUN_COST_USD` | 100 | An analysis whose estimate is above this is refused, and a run stops if its actual cost passes it |

The worker (`npm run worker`, or `VIDEO_WORKER=embedded`) runs analysis and reel exports. It needs
the same key and ffmpeg. Requests use the provider's server-side refusal fallback
(`fallbacks: "default"`): if the model declines a request for safety reasons, the API retries it
on a fallback model, and that is billed as described in the provider's documentation.

**Cost.** A coach picks the range (whole video or one quarter) and sees an estimate before
starting. The cost so far is shown while it runs and stored on the run. Estimates at the defaults
(1 frame/s, 768×432 frames ≈ 450 image tokens each, 10 frames per request):

| Footage analysed | Requests | Estimated cost |
|---|---|---|
| 8 minutes (one quarter of running time) | 60 | ≈ $3 |
| 32 minutes | 240 | ≈ $13 |
| 60 minutes | 450 | ≈ $24 |
| 90 minutes | 675 | ≈ $36 |

These are estimates from the token formula (output budgeted at 1,500 tokens per request). Real
costs on real game footage **have not been measured yet**. Chat answers and reports cost cents
each (a few thousand tokens of statistics per answer). Lower `AI_FRAME_FPS` or analyse one quarter
at a time to spend less.

**What the AI does and does not do (limitations).**
- It **suggests** plays (shots, rebounds, assists, steals, blocks, turnovers with type, fouls,
  opponent baskets) with a confidence. **Suggestions never enter statistics.** A coach confirms
  (and can correct player, type, period and clock), links the suggestion to a play already
  tracked live, or rejects it. Confirmed plays count exactly once. Rejected plays never count.
  Changing a final game needs explicit confirmation, and an undo voids the confirmed play.
- Players are identified **only by a legible jersey number matched to the roster**, from team
  uniforms the coach describes. There is no facial recognition, and no one is identified for being
  near the ball. Unreadable or ambiguous numbers are shown as "Player not identified" for the coach to fill in.
- Sampling at 1 frame per second **misses fast plays** (tips, quick steals, some fouls), and
  camera angle, distance, lighting and motion blur limit what can be read. Treat suggestions as a
  review aid, not a scorer. Accuracy on real game film has **not been measured**.
- Game clock and period are *estimated* from the quarters the coach marked on the video, and
  the coach can edit them before confirming.
- Chat and reports read only this team's official statistics, notes and AI review status through
  tools. Video links in answers are kept only when they point to a real moment returned by those
  tools. Other links are removed. Conversations are private to the person who had them.

## Not implemented

| Service | Variables | Purpose |
|---|---|---|
| Dedicated computer-vision service (detection, multi-object tracking, jersey OCR) | `VISION_SERVICE_URL` | Frame-by-frame tracking at full frame rate. Phase 5 uses a vision-language model on sampled frames instead; a dedicated CV service (GPU) would be needed for continuous tracking |
