import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { registerSchema, loginSchema } from '@hoopiq/shared';
import type { AppDeps } from '../app.ts';
import { users } from '../db/schema.ts';
import { parse } from '../lib/validate.ts';
import { HttpError, conflict } from '../lib/errors.ts';
import {
  hashPassword, verifyPassword, createSession, destroySession, setSessionCookie, SESSION_COOKIE, requireUser,
} from '../lib/auth.ts';

// Dummy hash so login timing is similar whether or not the email exists.
const DUMMY_HASH = await hashPassword('timing-equaliser-not-a-real-password');

export default async function authRoutes(app: FastifyInstance, { db, config }: AppDeps) {
  const rl = { config: { rateLimit: { max: config.authRateLimit, timeWindow: '1 minute' } } };

  app.post('/auth/register', rl, async (req, reply) => {
    const body = parse(registerSchema, req.body);
    const existing = await db.query.users.findFirst({ where: eq(users.email, body.email) });
    if (existing) throw conflict('An account with this email already exists');
    const [user] = await db.insert(users).values({
      email: body.email, displayName: body.displayName, passwordHash: await hashPassword(body.password),
    }).returning({ id: users.id, email: users.email, displayName: users.displayName });
    const s = await createSession(db, user!.id, config.sessionDays, req.headers['user-agent']);
    setSessionCookie(reply, s.token, s.expiresAt, config.cookieSecure);
    return reply.code(201).send({ user });
  });

  app.post('/auth/login', rl, async (req, reply) => {
    const body = parse(loginSchema, req.body);
    const user = await db.query.users.findFirst({ where: eq(users.email, body.email) });
    const ok = await verifyPassword(user?.passwordHash ?? DUMMY_HASH, body.password);
    if (!user || !ok) throw new HttpError(401, 'Incorrect email or password', 'invalid_credentials');
    const s = await createSession(db, user.id, config.sessionDays, req.headers['user-agent']);
    setSessionCookie(reply, s.token, s.expiresAt, config.cookieSecure);
    return { user: { id: user.id, email: user.email, displayName: user.displayName } };
  });

  app.post('/auth/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await destroySession(db, token);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/auth/me', async (req) => ({ user: requireUser(req) }));
}
