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

## Planned (not yet implemented — nothing below runs today)

| Phase | Service | Variables | Purpose |
|---|---|---|---|
| 5 | Anthropic Claude API | `ANTHROPIC_API_KEY` | Frame-level event suggestions, report writing, HoopIQ AI chat |
| 5 | Computer-vision service (Python: detection, tracking, jersey OCR) | `VISION_SERVICE_URL` | Player detection/tracking; GPU strongly recommended for full-length games |

Costs, limits and accuracy expectations for each AI component will be documented here when
those integrations are built and tested. Until a service is configured, the app will show an
honest "not configured" state, never placeholder results.
