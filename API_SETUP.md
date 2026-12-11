# API & Service Setup

All secrets are backend environment variables (see `.env.example`). Nothing secret is ever
bundled into the web app.

## Required now

| Service | Variable | Notes |
|---|---|---|
| PostgreSQL 14+ | `DATABASE_URL` | Migrations run on API start |

That's all Phase 1–3 need. The live tracker and statistics will work with no external services.

## Planned (not yet implemented — nothing below runs today)

| Phase | Service | Variables | Purpose |
|---|---|---|---|
| 4 | Redis 7 | `REDIS_URL` | Persistent job queue (BullMQ) for video processing |
| 4 | S3-compatible storage (AWS S3, Cloudflare R2, or MinIO self-hosted) | `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Private storage of original videos, clips, thumbnails; resumable multipart uploads |
| 4 | ffmpeg / ffprobe (installed on the worker host) | — | Metadata, thumbnails, segmenting, frame extraction, clip export |
| 5 | Anthropic Claude API | `ANTHROPIC_API_KEY` | Frame-level event suggestions, report writing, HoopIQ AI chat |
| 5 | Computer-vision service (Python: detection, tracking, jersey OCR) | `VISION_SERVICE_URL` | Player detection/tracking; GPU strongly recommended for full-length games |

Costs, limits and accuracy expectations for each AI component will be documented here when
those integrations are built and tested. Until a service is configured, the app will show an
honest "not configured" state, never placeholder results.
