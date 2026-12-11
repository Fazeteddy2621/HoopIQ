import { buildApp } from './app.ts';
import { config } from './config.ts';
import { runMigrations } from './db/migrate.ts';

await runMigrations(config.databaseUrl);
const app = await buildApp();

const shutdown = async () => {
  await app.close();
  await app.closeDb();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ port: config.port, host: config.host });
