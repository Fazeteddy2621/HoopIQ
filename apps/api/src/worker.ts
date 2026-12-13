import { config } from './config.ts';
import { createDb } from './db/client.ts';
import { runMigrations } from './db/migrate.ts';
import { createStorage } from './video/storage.ts';
import { createVideoQueue } from './video/queue.ts';
import { startVideoWorker } from './video/worker.ts';
import { createAiProvider, aiUnavailableReason } from './ai/index.ts';

/** Standalone video worker: `npm run worker`. Shares DATABASE_URL, REDIS_URL and VIDEO_DIR with the API. */
await runMigrations(config.databaseUrl);
const { db, sql } = createDb(config.databaseUrl);
const queue = createVideoQueue(config);
const worker = await startVideoWorker({ db, config, storage: createStorage(config), ai: createAiProvider(config) }, queue);
console.log(`HoopIQ video worker running (concurrency ${config.workerConcurrency}, storage ${config.storageDriver}, AI ${aiUnavailableReason(config) === null ? `${config.ai.provider} ${config.ai.model}` : 'not configured'})`);

const shutdown = async () => {
  // Let the current stage's job be picked up again by the next worker (stages are idempotent).
  await worker.close();
  await queue.close();
  await sql.end();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
