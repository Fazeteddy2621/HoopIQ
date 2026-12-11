import { useQuery } from '@tanstack/react-query';
import { gameStats, type GameEvent, type GameStats, type PlayerSeason, type TeamSeason, type PlayerInfo } from '@hoopiq/shared';
import { cachedGet } from './api.ts';
import type { LocalGame } from './db.ts';

export interface RosterInfo extends PlayerInfo { id: string; position: string | null; archivedAt: string | null }

/** Team season statistics (final games only). `seasonId` undefined = all seasons. Cached for offline use. */
export function useSeasonStats(teamId: string | undefined, seasonId: string | undefined) {
  return useQuery({
    queryKey: ['stats', teamId, seasonId ?? 'all'],
    enabled: !!teamId,
    queryFn: () => cachedGet<{ season: TeamSeason; players: RosterInfo[] }>(`/teams/${teamId}/stats${seasonId ? `?seasonId=${seasonId}` : ''}`),
  });
}

export function usePlayerStats(playerId: string | undefined, seasonId: string | undefined) {
  return useQuery({
    queryKey: ['stats', 'player', playerId, seasonId ?? 'all'],
    enabled: !!playerId,
    queryFn: () => cachedGet<{ player: PlayerSeason; teamGames: number }>(`/players/${playerId}/stats${seasonId ? `?seasonId=${seasonId}` : ''}`),
  });
}

/** Per-game stats from the copy on this device (works offline), with the same engine as the server. */
export function localGameStats(g: LocalGame, events: GameEvent[]): GameStats {
  return gameStats({ ...g, events, roster: g.roster.map((r) => ({ ...r, minutesOverrideMs: r.minutesOverrideMs ?? null })) });
}

export function nameLookup(players: readonly RosterInfo[] | readonly (PlayerInfo & { playerId: string })[]) {
  const m = new Map<string, PlayerInfo>();
  for (const p of players) m.set('playerId' in p ? p.playerId : p.id, p);
  return (id: string) => m.get(id);
}

/** Download text as a file. Adds a UTF-8 BOM so Excel shows accented names correctly. */
export function downloadCsv(filename: string, csv: string) {
  const blob = new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const fileSafe = (s: string) => s.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'export';

export const fmt1 = (n: number | null | undefined) => (n == null ? '—' : n.toFixed(1));
export const pct1 = (p: number | null) => (p == null ? '—' : `${(p * 100).toFixed(1)}%`);
export const shortDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
