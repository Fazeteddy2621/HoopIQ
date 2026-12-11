import { and, eq } from 'drizzle-orm';
import type { GameEventType } from '@hoopiq/shared';
import type { DB } from '../db/client.ts';
import { highlightClips, aiEvents, players } from '../db/schema.ts';

type Tx = Parameters<Parameters<DB['transaction']>[0]>[0];
export type ClipCategory = 'offense' | 'defense' | 'hustle' | 'other';

/** Which plays make highlights, and how good each kind is (for "best" reels). */
export const HIGHLIGHT: Partial<Record<GameEventType, { category: ClipCategory; label: string; score: number }>> = {
  FG3_MADE: { category: 'offense', label: '3-pointer', score: 3 },
  FG2_MADE: { category: 'offense', label: 'Basket', score: 2 },
  AST: { category: 'offense', label: 'Assist', score: 2 },
  BLK: { category: 'defense', label: 'Block', score: 2.5 },
  STL: { category: 'defense', label: 'Steal', score: 2.5 },
  OREB: { category: 'hustle', label: 'Offensive rebound', score: 1.5 },
};

/** Context around the moment of the play: the build-up before and the reaction after. */
export const PRE_MS = 6000;
export const POST_MS = 3000;

export function clipRange(eventMs: number, durationMs: number | null) {
  const end = Math.min(eventMs + POST_MS, durationMs ?? Number.MAX_SAFE_INTEGER);
  return { startMs: Math.max(0, eventMs - PRE_MS), endMs: Math.max(end, Math.max(0, eventMs - PRE_MS) + 1000) };
}

async function title(tx: Tx | DB, label: string, playerId: string | null, jersey: string | null) {
  if (playerId) {
    const p = await tx.query.players.findFirst({ where: eq(players.id, playerId), columns: { firstName: true, lastName: true, jerseyNumber: true } });
    if (p) return `${label} — ${p.firstName} ${p.lastName} (#${p.jerseyNumber})`;
  }
  return jersey ? `${label} — #${jersey} (unconfirmed)` : `${label} — player not identified`;
}

/**
 * Keep the clip that belongs to an AI event in step with its review state:
 * suggested → unverified clip (flagged); confirmed → verified clip for the confirmed player;
 * rejected → no clip. Only our team's plays become highlights.
 */
export async function syncClipForAiEvent(tx: Tx, aiEventId: string, gameId: string | null, durationMs: number | null, userId: string | null) {
  const ev = await tx.query.aiEvents.findFirst({ where: eq(aiEvents.id, aiEventId) });
  if (!ev) return;
  const type = (ev.status === 'confirmed' ? ev.confirmedType : ev.type) ?? ev.type;
  const h = HIGHLIGHT[type];
  const existing = await tx.query.highlightClips.findFirst({ where: eq(highlightClips.aiEventId, aiEventId) });
  const keep = h && ev.team === 'us' && ev.status !== 'rejected' && (ev.status === 'confirmed' || ev.confidence >= 0.6);
  if (!keep) {
    if (existing) await tx.delete(highlightClips).where(eq(highlightClips.id, existing.id));
    return;
  }
  const verified = ev.status === 'confirmed';
  const playerId = verified ? ev.confirmedPlayerId : ev.suggestedPlayerId;
  const values = {
    teamId: ev.teamId, videoId: ev.videoId, gameId, aiEventId, playerId, eventType: type, category: h.category,
    title: await title(tx, h.label, playerId, verified ? null : ev.jerseyNumber),
    ...clipRange(ev.videoMs, durationMs), eventMs: ev.videoMs, verified,
  };
  if (existing) await tx.update(highlightClips).set(values).where(and(eq(highlightClips.id, existing.id)));
  else await tx.insert(highlightClips).values({ ...values, createdBy: userId });
}
