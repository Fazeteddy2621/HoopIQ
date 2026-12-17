import { Worker, UnrecoverableError } from 'bullmq';
import { and, inArray, isNull } from 'drizzle-orm';
import { videoJobs, aiRuns, highlightReels, shareLinks } from '../db/schema.ts';
import { renderShare } from './share.ts';
import { analyzeRun } from '../ai/analyze.ts';
import { exportReel } from '../ai/reels.ts';
import type { AiProvider } from '../ai/provider.ts';
import { processVideo, PermanentError, type WorkerDeps } from './process.ts';
import { VIDEO_QUEUE, JOB_ATTEMPTS, redisConnection, type VideoJobData, type AnalyzeJobData, type ExportJobData, type ShareJobData, type QueueJobData, type VideoQueue } from './queue.ts';

/**
 * Background worker for video processing. It runs outside the request cycle (its own process via
 * `npm run worker`, or inside the API when VIDEO_WORKER=embedded), so processing continues when
 * nobody has the app open.
 */
export async function startVideoWorker(deps: WorkerDeps & { ai: AiProvider }, queue: VideoQueue, log: (msg: string) => void = console.log) {
  const worker = new Worker<QueueJobData>(VIDEO_QUEUE, async (job) => {
    const attempt = job.attemptsMade + 1;
    const max = job.opts.attempts ?? JOB_ATTEMPTS;
    try {
      if (job.name === 'analyze') return await analyzeRun(deps, (job.data as AnalyzeJobData).runId, attempt, max);
      if (job.name === 'export') {
        const d = job.data as ExportJobData;
        return await exportReel(deps, d.reelId, d.version, attempt, max);
      }
      if (job.name === 'share') return await renderShare(deps, (job.data as ShareJobData).shareId, attempt, max);
      await processVideo(deps, (job.data as VideoJobData).jobId, attempt, max);
    } catch (e) {
      if (e instanceof PermanentError) throw new UnrecoverableError(e.message);
      throw e;
    }
  }, {
    connection: redisConnection(deps.config.redisUrl),
    prefix: deps.config.queuePrefix,
    concurrency: deps.config.workerConcurrency,
    // ffmpeg runs in child processes, so the lock keeps renewing during long passes.
    lockDuration: 120_000,
  });
  worker.on('failed', (job, err) => log(`${job?.name} job ${job?.id} attempt failed: ${err.message}`));
  worker.on('error', (err) => log(`video worker error: ${err.message}`));

  // The database is the source of truth: re-deliver any unfinished job the queue lost (e.g. Redis was reset).
  const pending = await deps.db.select().from(videoJobs).where(inArray(videoJobs.status, ['queued', 'running']));
  for (const j of pending) {
    if (!(await queue.queue.getJob(j.id))) {
      await queue.enqueue({ jobId: j.id, videoId: j.videoId });
      log(`re-queued video job ${j.id}`);
    }
  }
  // Same for AI runs, reel exports and share renders.
  const runs = await deps.db.select().from(aiRuns).where(inArray(aiRuns.status, ['queued', 'running']));
  for (const r of runs) {
    const id = `ai-${r.id}-${r.attempts}`;
    if (!(await queue.queue.getJob(id))) await queue.enqueueAnalysis(r.id, r.attempts).catch(() => {});
  }
  const reels = await deps.db.select().from(highlightReels).where(inArray(highlightReels.exportStatus, ['queued', 'rendering']));
  for (const r of reels) {
    if (!(await queue.queue.getJob(`reel-${r.id}-${r.version}`))) await queue.enqueueExport(r.id, r.version).catch(() => {});
  }
  const shares = await deps.db.select().from(shareLinks).where(and(inArray(shareLinks.status, ['queued', 'rendering']), isNull(shareLinks.revokedAt)));
  for (const s of shares) {
    if (!(await queue.queue.getJob(`share-${s.id}`))) await queue.enqueueShare(s.id).catch(() => {});
  }
  return worker;
}
