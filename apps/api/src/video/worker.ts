import { Worker, UnrecoverableError } from 'bullmq';
import { inArray } from 'drizzle-orm';
import { videoJobs } from '../db/schema.ts';
import { processVideo, PermanentError, type WorkerDeps } from './process.ts';
import { VIDEO_QUEUE, JOB_ATTEMPTS, redisConnection, type VideoJobData, type VideoQueue } from './queue.ts';

/**
 * Background worker for video processing. It runs outside the request cycle (its own process via
 * `npm run worker`, or inside the API when VIDEO_WORKER=embedded), so processing continues when
 * nobody has the app open.
 */
export async function startVideoWorker(deps: WorkerDeps, queue: VideoQueue, log: (msg: string) => void = console.log) {
  const worker = new Worker<VideoJobData>(VIDEO_QUEUE, async (job) => {
    const attempt = job.attemptsMade + 1;
    const max = job.opts.attempts ?? JOB_ATTEMPTS;
    try {
      await processVideo(deps, job.data.jobId, attempt, max);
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
  worker.on('failed', (job, err) => log(`video job ${job?.data.jobId} attempt failed: ${err.message}`));
  worker.on('error', (err) => log(`video worker error: ${err.message}`));

  // The database is the source of truth: re-deliver any unfinished job the queue lost (e.g. Redis was reset).
  const pending = await deps.db.select().from(videoJobs).where(inArray(videoJobs.status, ['queued', 'running']));
  for (const j of pending) {
    if (!(await queue.queue.getJob(j.id))) {
      await queue.enqueue({ jobId: j.id, videoId: j.videoId });
      log(`re-queued video job ${j.id}`);
    }
  }
  return worker;
}
