import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { createDb, type DB } from './db/client.ts';
import { config as defaultConfig } from './config.ts';
import { HttpError } from './lib/errors.ts';
import { userFromToken, SESSION_COOKIE } from './lib/auth.ts';
import authRoutes from './routes/auth.ts';
import teamRoutes from './routes/teams.ts';
import playerRoutes from './routes/players.ts';
import gameRoutes from './routes/games.ts';
import syncRoutes from './routes/sync.ts';
import statsRoutes from './routes/stats.ts';
import noteRoutes from './routes/notes.ts';

export type AppConfig = typeof defaultConfig;
export interface AppDeps { db: DB; config: AppConfig }

export async function buildApp(overrides: Partial<AppConfig> = {}) {
  const config = { ...defaultConfig, ...overrides };
  const { db, sql } = createDb(config.databaseUrl);
  const app = Fastify({
    logger: config.logLevel === 'silent' ? false : { level: config.logLevel },
    bodyLimit: 2 * 1024 * 1024,
    trustProxy: true,
  });

  await app.register(cookie);
  await app.register(cors, { origin: config.corsOrigins, credentials: true });
  await app.register(rateLimit, { global: false });

  app.decorateRequest('user', null);
  app.addHook('onRequest', async (req) => {
    req.user = await userFromToken(db, req.cookies[SESSION_COOKIE]);
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      return reply.code(err.status).send({ error: err.code, message: err.message, details: err.details });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) {
      return reply.code(status).send({ error: 'request_error', message: (err as Error).message });
    }
    req.log.error(err);
    return reply.code(500).send({ error: 'internal', message: 'Something went wrong on the server' });
  });

  const deps: AppDeps = { db, config };
  await app.register(async (api) => {
    api.get('/health', async () => {
      await sql`select 1`;
      return { ok: true };
    });
    await authRoutes(api, deps);
    await teamRoutes(api, deps);
    await playerRoutes(api, deps);
    await gameRoutes(api, deps);
    await syncRoutes(api, deps);
    await statsRoutes(api, deps);
    await noteRoutes(api, deps);
  }, { prefix: '/api' });

  app.addHook('onClose', async () => { await sql.end(); });
  return app;
}
