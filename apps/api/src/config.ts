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
  publicShareRateLimit: Number(env('PUBLIC_SHARE_RATE_LIMIT_PER_MIN', '120')),

  // ── Video (Phase 4) ──
  /** 'local' (filesystem under VIDEO_DIR) or 's3' (any S3-compatible object store). */
  storageDriver: env('STORAGE_DRIVER', 'local') as 'local' | 's3',
  /** Local storage root, and the staging area for upload parts on every driver (API + worker must share it). */
  videoDir: path.resolve(env('VIDEO_DIR', REPO_DATA)),
  /** Built web app (apps/web/dist) to serve from the API, so web + API share one origin. Empty = API only (dev uses Vite). */
  webDist: env('WEB_DIST', ''),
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


  // ── HoopIQ AI (Phase 5) ── Keys live only here, on the server. Without a key every AI feature reports itself unavailable.
  ai: (() => {
    const anthropicApiKey = process.env.ANTHROPIC_API_KEY || undefined;
    const geminiApiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || undefined;
    /** 'gemini' (Google AI Studio), 'anthropic' (Claude) or 'none'. Default: whichever key is set (Gemini first). */
    const provider = env('AI_PROVIDER', geminiApiKey ? 'gemini' : anthropicApiKey ? 'anthropic' : 'none') as AiProviderName;
    const gemini = provider === 'gemini';
    return {
      /** AI features are on hold: off unless AI_FEATURES=on. When off, the app hides every AI screen and no AI provider is used. */
      enabled: env('AI_FEATURES', 'off') === 'on',
      provider, anthropicApiKey, geminiApiKey,
      model: env('AI_MODEL', gemini ? 'gemini-3.6-flash' : 'claude-opus-5-5'),
      /** Gemini only: detail per frame (low ≈ 280, medium ≈ 560, high ≈ 1120 tokens). Jersey numbers need at least medium. */
      geminiMediaResolution: env('AI_GEMINI_MEDIA_RESOLUTION', 'medium') as 'low' | 'medium' | 'high',
      /** USD per million tokens, for the cost estimates shown before and after a run (list prices of the default models). */
      inputPricePerMTok: Number(env('AI_INPUT_PRICE_PER_MTOK', gemini ? '1.5' : '4')),
      outputPricePerMTok: Number(env('AI_OUTPUT_PRICE_PER_MTOK', gemini ? '7.5' : '20')),
      /** Effort for video analysis, chat and reports (low | medium | high | xhigh | max). */
      visionEffort: env('AI_VISION_EFFORT', 'medium') as 'low' | 'medium' | 'high' | 'xhigh' | 'max',
      chatEffort: env('AI_CHAT_EFFORT', 'medium') as 'low' | 'medium' | 'high' | 'xhigh' | 'max',
      /** Frames sampled per second of video, and their width in pixels. Both drive cost. */
      frameFps: Number(env('AI_FRAME_FPS', '1')),
      frameWidth: Number(env('AI_FRAME_WIDTH', '768')),
      /** Frames sent per request; consecutive windows overlap by AI_WINDOW_OVERLAP frames. */
      windowFrames: Number(env('AI_WINDOW_FRAMES', '10')),
      windowOverlap: Number(env('AI_WINDOW_OVERLAP', '2')),
      /** Minimum jersey-reading confidence before a roster player is suggested. */
      identityThreshold: Number(env('AI_IDENTITY_THRESHOLD', '0.8')),
      /** Hard ceiling on the estimated cost of one analysis run. */
      maxRunCostUsd: Number(env('AI_MAX_RUN_COST_USD', '100')),
    };
  })(),
};

export type AiProviderName = 'gemini' | 'anthropic' | 'none';
