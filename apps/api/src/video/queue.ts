import { Queue } from 'bullmq';
import type { AppConfig } from '../app.ts';

export const VIDEO_QUEUE = 'video-processing';
export interface VideoJobData { jobId: string; videoId: string }
/** AI analysis run (Phase 5). */
export interface AnalyzeJobData { runId: string }
/** Highlight reel export (Phase 5). */
export interface ExportJobData { reelId: string; version: number }
/** Share link render. */
export interface ShareJobData { shareId: string }
export type QueueJobData = VideoJobData | AnalyzeJobData | ExportJobData | ShareJobData;

/** Redis connection options from REDIS_URL (redis://user:pass@host:port/db, or rediss:// for TLS). */
export function redisConnection(url: string) {
  const u = new URL(url);
  return {
    host: u.hostname || 'localhost',
    port: Number(u.port || 6379),
    username: u.username ? decodeURIComponent(u.username) : undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    db: u.pathname.length > 1 ? Number(u.pathname.slice(1)) : 0,
    tls: u.protocol === 'rediss:' ? {} : undefined,
    // Look up both IPv4 and IPv6: some hosts' private networks (e.g. Railway's) resolve to IPv6 only.
    family: 0,
    // Required by BullMQ workers (blocking commands); harmless for producers.
    maxRetriesPerRequest: null,
  };
}

/** Attempts per job; transient failures (storage hiccups, a killed worker) are retried with backoff. */
export const JOB_ATTEMPTS = 3;

export function createVideoQueue(config: AppConfig) {
  const queue = new Queue<QueueJobData>(VIDEO_QUEUE, { connection: redisConnection(config.redisUrl), prefix: config.queuePrefix });
  // A Redis outage must not crash the API; enqueue calls surface their own errors.
  queue.on('error', () => {});
  return {
    queue,
    async enqueue(data: VideoJobData) {
      await queue.add('process', data, {
        jobId: data.jobId,
        attempts: JOB_ATTEMPTS,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 1000,
        removeOnFail: 1000,
      });
    },
    /** AI analysis: one BullMQ job per attempt round; the DB run row is the source of truth. */
    async enqueueAnalysis(runId: string, round: number) {
      await queue.add('analyze', { runId }, {
        jobId: `ai-${runId}-${round}`, attempts: JOB_ATTEMPTS, backoff: { type: 'exponential', delay: 15000 },
        removeOnComplete: 1000, removeOnFail: 1000,
      });
    },
    async enqueueExport(reelId: string, version: number) {
      await queue.add('export', { reelId, version }, {
        jobId: `reel-${reelId}-${version}`, attempts: JOB_ATTEMPTS, backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 1000, removeOnFail: 1000,
      });
    },
    async enqueueShare(shareId: string) {
      await queue.add('share', { shareId }, {
        jobId: `share-${shareId}`, attempts: JOB_ATTEMPTS, backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 1000, removeOnFail: 1000,
      });
    },
    async remove(jobId: string) {
      const job = await queue.getJob(jobId);
      // An active job is locked by its worker; the worker notices the video is gone and stops.
      if (job && !(await job.isActive())) await job.remove().catch(() => {});
    },
    close: () => queue.close(),
  };
}
export type VideoQueue = ReturnType<typeof createVideoQueue>;
