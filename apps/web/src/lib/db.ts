import { Dexie, type EntityTable } from 'dexie';
import type { ClockState, GameEvent, GameSettings, SyncOp, SyncResult, NoteCreate } from '@hoopiq/shared';

/**
 * On-device database (IndexedDB). The live tracker reads and writes only here;
 * the outbox carries every change to the server (see sync.ts). This is what
 * makes tracking work offline and survive refreshes or the app being closed.
 */

export interface LocalRosterEntry {
  playerId: string;
  starter: boolean;
  jerseyNumber: string;
  firstName: string;
  lastName: string;
  position: string | null;
  minutesOverrideMs: number | null;
}

export interface LocalGame {
  id: string;
  teamId: string;
  seasonId: string;
  opponent: string;
  scheduledAt: string;
  location: string | null;
  homeAway: 'home' | 'away' | 'neutral';
  info: string | null;
  settings: GameSettings;
  status: 'scheduled' | 'live' | 'final';
  clock: ClockState;
  /** Server metadata version (for conflict detection on edits). */
  version: number;
  roster: LocalRosterEntry[];
  /** Device-local: last time this record changed here. */
  localUpdatedAt: number;
}

export type LocalNote = NoteCreate & { createdAt: string };

export interface OutboxItem {
  seq?: number;
  opId: string;
  gameId: string | null;
  op: SyncOp;
  status: 'pending' | 'inflight' | 'rejected';
  attempts: number;
  code?: SyncResult['code'];
  message?: string;
}

export interface CacheEntry { key: string; value: unknown; at: number }

export const db = new Dexie('hoopiq') as Dexie & {
  games: EntityTable<LocalGame, 'id'>;
  events: EntityTable<GameEvent, 'id'>;
  notes: EntityTable<LocalNote, 'id'>;
  outbox: EntityTable<OutboxItem, 'seq'>;
  cache: EntityTable<CacheEntry, 'key'>;
};

db.version(1).stores({
  games: 'id, teamId, status',
  events: 'id, gameId, [gameId+recordedAt]',
  notes: 'id, gameId, teamId',
  outbox: '++seq, &opId, status, gameId',
  cache: 'key',
});

export async function cacheGet<T>(key: string): Promise<T | undefined> {
  return (await db.cache.get(key))?.value as T | undefined;
}
export async function cachePut(key: string, value: unknown) {
  await db.cache.put({ key, value, at: Date.now() });
}

/** Wipe all on-device data (sign-out on a shared device). */
export async function clearLocalData() {
  await Promise.all([db.games.clear(), db.events.clear(), db.notes.clear(), db.outbox.clear(), db.cache.clear()]);
}
