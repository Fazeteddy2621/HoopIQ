import { createHash, randomBytes } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { and, eq, gt } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { DB } from '../db/client.ts';
import { sessions, users, teamMembers } from '../db/schema.ts';
import { HttpError, notFound } from './errors.ts';

export const SESSION_COOKIE = 'hoopiq_session';

export const hashPassword = (pw: string) => hash(pw, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
export const verifyPassword = (h: string, pw: string) => verify(h, pw);

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export async function createSession(db: DB, userId: string, days: number, userAgent?: string) {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + days * 86400_000);
  await db.insert(sessions).values({
    tokenHash: sha256(token), userId, expiresAt: expiresAt.toISOString(), userAgent: userAgent?.slice(0, 300),
  });
  return { token, expiresAt };
}

export async function destroySession(db: DB, token: string) {
  await db.delete(sessions).where(eq(sessions.tokenHash, sha256(token)));
}

export interface AuthUser { id: string; email: string; displayName: string }

export async function userFromToken(db: DB, token: string | undefined): Promise<AuthUser | null> {
  if (!token) return null;
  const rows = await db
    .select({ id: users.id, email: users.email, displayName: users.displayName })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, sha256(token)), gt(sessions.expiresAt, new Date().toISOString())))
    .limit(1);
  return rows[0] ?? null;
}

declare module 'fastify' {
  interface FastifyRequest { user: AuthUser | null }
}

export function requireUser(req: FastifyRequest): AuthUser {
  if (!req.user) throw new HttpError(401, 'Sign in required', 'unauthenticated');
  return req.user;
}

export type Role = 'owner' | 'coach' | 'viewer';
const RANK: Record<Role, number> = { viewer: 0, coach: 1, owner: 2 };

/**
 * Authorize access to a team. Returns 404 (not 403) for teams the user is not a
 * member of so the existence of other users' teams is never revealed.
 */
export async function requireTeam(db: DB, userId: string, teamId: string, min: Role = 'viewer'): Promise<Role> {
  const row = await db.query.teamMembers.findFirst({
    where: and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)),
  });
  if (!row) throw notFound('Team not found');
  if (RANK[row.role] < RANK[min]) throw new HttpError(403, `Requires ${min} access`, 'forbidden');
  return row.role;
}

export function setSessionCookie(reply: FastifyReply, token: string, expires: Date, secure: boolean) {
  reply.setCookie(SESSION_COOKIE, token, { httpOnly: true, sameSite: 'lax', secure, path: '/', expires });
}
