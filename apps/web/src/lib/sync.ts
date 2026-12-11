import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { gameEventSchema, type SyncResult, type GameEvent } from '@hoopiq/shared';
import { api, ApiError } from './api.ts';
import { db, type LocalGame, type LocalNote } from './db.ts';

/**
 * Outbox sync engine.
 *  - Sends pending ops in order, in batches, to POST /api/sync.
 *  - Applied / duplicate → removed from the outbox.
 *  - Rejected → kept and shown to the user (never silently dropped).
 *  - Network failure → stays pending; retried with backoff, on reconnect, and on focus.
 */

type Listener = () => void;
const listeners = new Set<Listener>();
const state = { online: typeof navigator === 'undefined' ? true : navigator.onLine, syncing: false, lastSyncedAt: 0, lastError: '' as string };
let snapshot = { ...state };
/** Called after ops were accepted by the server, so cached server reads can be refreshed. */
const appliedListeners = new Set<() => void>();
export function onApplied(fn: () => void) { appliedListeners.add(fn); return () => { appliedListeners.delete(fn); }; }

function emit() { snapshot = { ...state }; listeners.forEach((l) => l()); }

let timer: ReturnType<typeof setTimeout> | null = null;
let backoff = 2000;
let flushing: Promise<void> | null = null;

export function scheduleFlush(delay = 250) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; void flush(); }, delay);
}

export function flush(): Promise<void> {
  if (!flushing) flushing = doFlush().finally(() => { flushing = null; });
  return flushing;
}

async function doFlush() {
  // Recover items left in-flight by a crash or closed tab: the server op ledger makes resending safe.
  await db.outbox.where('status').equals('inflight').modify({ status: 'pending' });
  for (;;) {
    const batch = await db.outbox.where('status').equals('pending').sortBy('seq').then((r) => r.slice(0, 100));
    if (!batch.length) { backoff = 2000; return; }
    // Ops are strictly ordered: never send an op while an earlier one for the same game is rejected.
    const blockedGames = new Set((await db.outbox.where('status').equals('rejected').toArray()).map((o) => o.gameId).filter(Boolean));
    const sendable = batch.filter((o) => !o.gameId || !blockedGames.has(o.gameId));
    if (!sendable.length) return;
    await db.outbox.bulkUpdate(sendable.map((o) => ({ key: o.seq!, changes: { status: 'inflight' as const, attempts: o.attempts + 1 } })));
    state.syncing = true; emit();
    let results: SyncResult[];
    try {
      results = (await api<{ results: SyncResult[] }>('/sync', { body: { ops: sendable.map((o) => o.op) } })).results;
      state.online = true;
    } catch (e) {
      await db.outbox.bulkUpdate(sendable.map((o) => ({ key: o.seq!, changes: { status: 'pending' as const } })));
      state.syncing = false;
      if (e instanceof ApiError && e.status === 0) state.online = false;
      state.lastError = e instanceof Error ? e.message : 'Sync failed';
      emit();
      if (!(e instanceof ApiError && e.status === 401)) {
        backoff = Math.min(backoff * 2, 60000);
        scheduleFlush(backoff);
      }
      return;
    }
    const byId = new Map(results.map((r) => [r.opId, r]));
    const touchedGames = new Set<string>();
    await db.transaction('rw', db.outbox, async () => {
      for (const o of sendable) {
        const r = byId.get(o.opId);
        if (!r) { await db.outbox.update(o.seq!, { status: 'pending' }); continue; }
        if (r.status === 'rejected') await db.outbox.update(o.seq!, { status: 'rejected', code: r.code, message: r.message });
        else { await db.outbox.delete(o.seq!); if (o.gameId) touchedGames.add(o.gameId); }
      }
    });
    state.syncing = false; state.lastSyncedAt = Date.now(); state.lastError = ''; emit();
    if (touchedGames.size || sendable.some((o) => !o.gameId)) appliedListeners.forEach((fn) => fn());
    // Pull server truth for games whose ops all went through (keeps devices converged).
    for (const g of touchedGames) {
      const left = await db.outbox.where('gameId').equals(g).count();
      if (!left) await pullGame(g).catch(() => {});
    }
  }
}

interface ServerGame {
  game: Omit<LocalGame, 'roster' | 'localUpdatedAt' | 'clock'> & { clock: LocalGame['clock'] | null };
  roster: LocalGame['roster'];
  events: GameEvent[];
  notes: (LocalNote & { createdAt: string })[];
}

/**
 * Merge the server copy of a game into the device. Server data never
 * overwrites local changes that are still waiting in the outbox.
 */
export async function pullGame(gameId: string, opts: { replace?: boolean } = {}) {
  const s = await api<ServerGame>(`/games/${gameId}`);
  await db.transaction('rw', db.games, db.events, db.notes, db.outbox, async () => {
    const pending = await db.outbox.where('gameId').equals(gameId).count();
    const local = await db.games.get(gameId);
    const keepLocalState = !!local && pending > 0 && !opts.replace;
    const g = s.game;
    await db.games.put({
      id: g.id, teamId: g.teamId, seasonId: g.seasonId, opponent: g.opponent, scheduledAt: g.scheduledAt,
      location: g.location, homeAway: g.homeAway, info: g.info, settings: g.settings, version: g.version,
      status: keepLocalState ? local!.status : g.status,
      clock: keepLocalState ? local!.clock : g.clock ?? local?.clock ?? { period: 1, clockMs: g.settings.periodMinutes * 60000, running: false, anchorAt: Date.now() },
      roster: keepLocalState ? mergeRoster(local!.roster, s.roster) : s.roster,
      localUpdatedAt: Date.now(),
    });
    const serverEvents = s.events.map((e) => gameEventSchema.parse(e));
    if (opts.replace) await db.events.where('gameId').equals(gameId).delete();
    for (const e of serverEvents) {
      const mine = await db.events.get(e.id);
      // Voiding is one-way: keep whichever side has it voided.
      await db.events.put(mine?.voidedAt && !e.voidedAt ? { ...e, voidedAt: mine.voidedAt, voidReason: mine.voidReason } : e);
    }
    for (const n of s.notes) await db.notes.put({ ...n, noteDate: n.noteDate.slice(0, 10) });
  });
}

function mergeRoster(local: LocalGame['roster'], server: LocalGame['roster']) {
  const out = new Map(server.map((r) => [r.playerId, r]));
  for (const r of local) if (!out.has(r.playerId)) out.set(r.playerId, r);
  return [...out.values()];
}

export function useSyncState() {
  const s = useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => snapshot);
  const counts = useLiveQuery(async () => ({
    pending: await db.outbox.where('status').anyOf('pending', 'inflight').count(),
    rejected: await db.outbox.where('status').equals('rejected').count(),
  }), [], { pending: 0, rejected: 0 });
  return { ...s, ...counts };
}

/** Starts background syncing. Mount once at the app root. */
export function useSyncEngine(enabled: boolean) {
  const qc = useQueryClient();
  // Server-side lists (scores, statuses) change once our ops land: refetch them.
  useEffect(() => onApplied(() => {
    void qc.invalidateQueries({ queryKey: ['games'] });
    void qc.invalidateQueries({ queryKey: ['player'] });
    void qc.invalidateQueries({ queryKey: ['stats'] });
    void qc.invalidateQueries({ queryKey: ['notes'] });
    void qc.invalidateQueries({ queryKey: ['videos', 'timeline'] });
  }), [qc]);
  useEffect(() => {
    if (!enabled) return;
    const online = () => { state.online = true; emit(); backoff = 2000; scheduleFlush(0); };
    const offline = () => { state.online = false; emit(); };
    const visible = () => { if (document.visibilityState === 'visible') scheduleFlush(0); };
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    document.addEventListener('visibilitychange', visible);
    const interval = setInterval(() => scheduleFlush(0), 15000);
    scheduleFlush(0);
    return () => {
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', visible);
      clearInterval(interval);
    };
  }, [enabled]);
}
