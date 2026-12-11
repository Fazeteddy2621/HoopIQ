import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** All configuration comes from environment variables (see .env.example). Secrets never reach the frontend. */
function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Missing required environment variable ${name}`);
  return v;
}

const REPO_DATA = fileURLToPath(new URL('../../../data/videos', import.meta.url));

export const config = {
  port: Number(env('PORT', '3001')),
  host: env('HOST', '0.0.0.0'),
  databaseUrl: env('DATABASE_URL', 'postgres://hoopiq:hoopiq@localhost:5432/hoopiq'),
  /** Comma-separated allowed origins for the web app (dev). In production serve web + API from one origin. */
  corsOrigins: env('CORS_ORIGINS', 'http://localhost:5173').split(',').map((s) => s.trim()),
  cookieSecure: env('COOKIE_SECURE', process.env.NODE_ENV === 'production' ? 'true' : 'false') === 'true',
  sessionDays: Number(env('SESSION_DAYS', '30')),
  logLevel: env('LOG_LEVEL', 'info'),
  /** Max sign-in / sign-up attempts per IP per minute (brute-force protection). */
  authRateLimit: Number(env('AUTH_RATE_LIMIT_PER_MIN', '10')),

  // ── Video (Phase 4) ──
  /** 'local' (filesystem under VIDEO_DIR) or 's3' (any S3-compatible object store). */
  storageDriver: env('STORAGE_DRIVER', 'local') as 'local' | 's3',
  /** Local storage root, and the staging area for upload parts on every driver (API + worker must share it). */
  videoDir: path.resolve(env('VIDEO_DIR', REPO_DATA)),
  s3: {
    endpoint: process.env.S3_ENDPOINT || undefined,
    region: env('S3_REGION', 'us-east-1'),
    bucket: env('S3_BUCKET', ''),
    accessKeyId: process.env.S3_ACCESS_KEY_ID || undefined,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || undefined,
    forcePathStyle: env('S3_FORCE_PATH_STYLE', 'true') === 'true',
  },
  /** Largest single upload accepted (default 32 GiB, enough for a 2-hour 4K phone recording). */
  maxVideoBytes: Number(env('MAX_VIDEO_BYTES', String(32 * 1024 ** 3))),
  /** Total video storage per team (default 500 GiB). */
  teamStorageQuotaBytes: Number(env('TEAM_STORAGE_QUOTA_BYTES', String(500 * 1024 ** 3))),
  /** Upload part size chosen by the server; clients upload in parts of exactly this size. */
  uploadPartBytes: Number(env('UPLOAD_PART_BYTES', String(8 * 1024 ** 2))),
  redisUrl: env('REDIS_URL', 'redis://localhost:6379'),
  /** Redis key prefix for the job queue (lets dev, test and e2e share one Redis). */
  queuePrefix: env('QUEUE_PREFIX', 'hoopiq'),
  /** 'separate': run `npm run worker`. 'embedded': the API process also runs the worker (single-box setups, e2e). */
  videoWorker: env('VIDEO_WORKER', 'separate') as 'separate' | 'embedded',
  workerConcurrency: Number(env('WORKER_CONCURRENCY', '1')),
  ffmpegPath: env('FFMPEG_PATH', 'ffmpeg'),
  ffprobePath: env('FFPROBE_PATH', 'ffprobe'),
  /** 'auto': make an H.264 playback copy only when the original will not play in browsers. */
  videoProxy: env('VIDEO_PROXY', 'auto') as 'auto' | 'always' | 'never',
  /** Shortest pause (seconds) reported as a possible quarter break. */
  breakMinSeconds: Number(env('BREAK_MIN_SECONDS', '20')),
  /** Length of the analysis segments a long recording is divided into. */
  segmentSeconds: Number(env('SEGMENT_SECONDS', '300')),
};
