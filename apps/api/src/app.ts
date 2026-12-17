import Fastify, { type FastifyReply } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import path from 'node:path';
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
import videoRoutes from './routes/videos.ts';
import { createStorage, type Storage } from './video/storage.ts';
import { createVideoQueue, type VideoQueue } from './video/queue.ts';
import { startVideoWorker } from './video/worker.ts';
import { createAiProvider } from './ai/index.ts';
import type { AiProvider } from './ai/provider.ts';
import aiRoutes from './routes/ai.ts';
import shareRoutes from './routes/shares.ts';
import highlightRoutes from './routes/highlights.ts';
import assistantRoutes from './routes/assistant.ts';

export type AppConfig = typeof defaultConfig;

declare module 'fastify' {
  interface FastifyInstance {
    /** Video storage + queue, exposed for the worker entry point and tests. */
    videoDeps: { db: DB; config: AppConfig; storage: Storage; queue: VideoQueue; ai: AiProvider };
  }
}
export interface AppDeps { db: DB; config: AppConfig }

/** `opts.ai` replaces the configured AI provider (tests inject a scripted provider; production never does). */
export async function buildApp(overrides: Partial<AppConfig> = {}, opts: { ai?: AiProvider } = {}) {
  const config = { ...defaultConfig, ...overrides };
  if (config.webDist && !existsSync(path.join(path.resolve(config.webDist), 'index.html'))) {
    throw new Error(`WEB_DIST is set but ${path.resolve(config.webDist)}/index.html does not exist. Build the web app first.`);
  }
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
  const storage = createStorage(config);
  const queue = createVideoQueue(config);
  const ai = opts.ai ?? createAiProvider(config);
  const worker = config.videoWorker === 'embedded'
    ? await startVideoWorker({ db, config, storage, ai }, queue, (m) => app.log.info(m))
    : null;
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
    await videoRoutes(api, { ...deps, storage, queue });
    await aiRoutes(api, { ...deps, storage, queue, ai });
    await highlightRoutes(api, { ...deps, storage, queue });
    await shareRoutes(api, { ...deps, storage, queue });
    await assistantRoutes(api, { ...deps, ai });
  }, { prefix: '/api' });

  if (config.webDist) {
    const root = path.resolve(config.webDist);
    await app.register(fastifyStatic, {
      root, wildcard: true, cacheControl: false, index: false,
      // Hashed build assets never change; everything else (index.html, sw.js, manifest) must be revalidated.
      setHeaders: (res, file) => res.header('Cache-Control', file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache'),
    });
    const shell = (reply: FastifyReply) => reply.header('Cache-Control', 'no-cache').type('text/html').sendFile('index.html');
    app.get('/', (_req, reply) => shell(reply));
    // Client-side routes (/games/…, /s/<token>) get the app shell; unknown /api paths stay JSON 404s.
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/') && req.url !== '/api') return shell(reply);
      return reply.code(404).send({ error: 'not_found', message: 'Not found' });
    });
  }

  app.addHook('onClose', async () => {
    await worker?.close();
    await queue.close();
    await sql.end();
  });
  app.decorate('videoDeps', { db, config, storage, queue, ai });
  return app;
}
