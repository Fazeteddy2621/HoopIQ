import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { deriveLiveState, periodConfig, type GameEvent } from '@hoopiq/shared';
import { db, type LocalGame, type LocalNote } from './db.ts';
import { pullGame } from './sync.ts';
import { ApiError } from './api.ts';

/** Re-render on an interval while `active` (drives the running game clock). */
export function useNow(active: boolean, ms = 100) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [active, ms]);
  return active ? now : Date.now();
}

export interface LocalGameData {
  loading: boolean;
  notFound: boolean;
  error: string | null;
  game: LocalGame | null;
  events: GameEvent[];
  notes: LocalNote[];
}

/**
 * A game as stored on this device, live-updating. If it isn't on the device
 * yet (e.g. opened from another device's history) it is pulled from the server.
 */
export function useLocalGame(id: string): LocalGameData {
  const row = useLiveQuery(async () => ({ g: (await db.games.get(id)) ?? null }), [id]);
  const events = useLiveQuery(() => db.events.where('gameId').equals(id).sortBy('recordedAt'), [id], [] as GameEvent[]);
  const notes = useLiveQuery(() => db.notes.where('gameId').equals(id).sortBy('createdAt'), [id], [] as LocalNote[]);
  const [fetchState, setFetchState] = useState<{ notFound: boolean; error: string | null; done: boolean }>({ notFound: false, error: null, done: false });

  useEffect(() => {
    let cancelled = false;
    setFetchState({ notFound: false, error: null, done: false });
    pullGame(id)
      .then(() => !cancelled && setFetchState({ notFound: false, error: null, done: true }))
      .catch((e) => {
        if (cancelled) return;
        if (e instanceof ApiError && e.status === 404) setFetchState({ notFound: true, error: null, done: true });
        else setFetchState({ notFound: false, error: e instanceof Error ? e.message : 'Could not load game', done: true });
      });
    return () => { cancelled = true; };
  }, [id]);

  const game = row?.g ?? null;
  return {
    loading: row === undefined || (!game && !fetchState.done),
    // A game created offline exists only on this device until it syncs; that's not "not found".
    notFound: !game && fetchState.notFound,
    error: !game ? fetchState.error : null,
    game, events, notes,
  };
}

export function useLiveState(game: LocalGame | null, events: GameEvent[], now: number) {
  const overrides = useMemo(() => new Map(game?.roster.map((r) => [r.playerId, r.minutesOverrideMs]) ?? []), [game?.roster]);
  return useMemo(
    () => (game ? deriveLiveState(events, game.settings, game.clock, overrides, now) : null),
    [game, events, overrides, now],
  );
}

export { periodConfig };
