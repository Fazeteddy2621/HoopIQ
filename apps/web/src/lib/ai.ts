import { useQuery } from '@tanstack/react-query';
import type { GameEventType, TurnoverType } from '@hoopiq/shared';
import { api } from './api.ts';

export interface AiUsage { inputTokens: number; outputTokens: number; cacheReadTokens: number; requests: number; costUsd: number }
export interface AiStatus {
  /** AI features are shown only when the server turns them on (AI_FEATURES=on). */
  enabled: boolean;
  configured: boolean; provider: string; model: string | null; reason: string | null;
  features: { videoAnalysis: boolean; chat: boolean; reports: boolean };
  analysis: { frameFps: number; frameWidth: number; windowFrames: number; inputPricePerMTok: number; outputPricePerMTok: number; maxRunCostUsd: number };
}
export interface AiRun {
  id: string; videoId: string; status: 'queued' | 'running' | 'complete' | 'failed' | 'cancelled'; provider: string; model: string;
  startMs: number; endMs: number; doneMs: number; ourJersey: string; oppJersey: string; framesAnalyzed: number;
  windowsTotal: number; windowsDone: number; usage: AiUsage; error: string | null; queuedAt: string; finishedAt: string | null;
}
export interface Analysis { configured: boolean; runs: AiRun[]; counts: { suggested: number; confirmed: number; rejected: number; unidentified: number } }
export interface Estimate { configured: boolean; model: string | null; startMs: number; endMs: number; windows: number; frames: number; inputTokens: number; outputTokens: number; costUsd: number; maxRunCostUsd: number }

export type AiEventType = GameEventType;
export interface AiEvent {
  id: string; runId: string; videoId: string; trackId: string | null; type: AiEventType; team: 'us' | 'opp' | 'unknown';
  videoMs: number; confidence: number; jerseyNumber: string | null; jerseyConfidence: number | null;
  suggestedPlayerId: string | null; identity: 'identified' | 'unidentified' | 'team'; identityReason: string | null;
  turnoverType: TurnoverType | null; value: number | null; description: string; status: 'suggested' | 'confirmed' | 'rejected';
  reviewedAt: string | null; confirmedType: AiEventType | null; confirmedPlayerId: string | null; corrected: boolean;
  gameEventId: string | null; matchedExisting: boolean; rejectReason: string | null;
  placement: { period: number; clockMs: number; clockEstimated: boolean } | null;
}
export interface RosterRow { playerId: string; jerseyNumber: string; firstName: string; lastName: string }
export interface AiEventsResponse {
  game: { id: string; opponent: string; status: string; settings: { periods: number; periodMinutes: number; overtimeMinutes: number } } | null;
  roster: RosterRow[];
  events: AiEvent[];
}
export interface Track {
  id: string; runId: string; label: string; team: 'us' | 'opp' | 'unknown'; jerseyNumber: string | null; jerseyConfidence: number | null;
  appearance: string | null; playerId: string | null; identity: 'identified' | 'unidentified' | 'corrected'; identityReason: string | null; firstMs: number; lastMs: number;
}

export interface Clip {
  id: string; teamId: string; videoId: string; gameId: string | null; aiEventId: string | null; playerId: string | null;
  eventType: AiEventType | null; category: 'offense' | 'defense' | 'hustle' | 'other'; title: string; startMs: number; endMs: number;
  eventMs: number; verified: boolean; videoTitle?: string; gameDate?: string | null; opponent?: string | null;
}
export const REEL_KINDS = ['best', 'offense', 'defense', 'hustle', 'complete_game', 'last5', 'last10', 'season', 'custom'] as const;
export type ReelKind = (typeof REEL_KINDS)[number];
export const REEL_KIND_LABEL: Record<ReelKind, string> = {
  best: 'Best overall', offense: 'Offensive', defense: 'Defensive', hustle: 'Hustle', complete_game: 'Complete game',
  last5: 'Last 5 games', last10: 'Last 10 games', season: 'Season', custom: 'Custom',
};
export interface Reel {
  id: string; teamId: string; playerId: string | null; gameId: string | null; kind: ReelKind; title: string;
  exportStatus: 'none' | 'queued' | 'rendering' | 'ready' | 'failed'; exportProgress: number; exportError: string | null;
  exportedVersion: number | null; version: number; hasExport: boolean; exportStale: boolean; updatedAt: string;
  clipCount?: number; durationMs: number;
}
export interface ReelItem { reelId: string; position: number; clipId: string; startMs: number; endMs: number; clip: Clip; videoTitle: string; videoDurationMs: number | null }
export interface ReelDetail extends Reel { items: ReelItem[] }

export interface Citation { href: string; label: string }
export interface Conversation { id: string; teamId: string; title: string; createdAt: string; updatedAt: string }
export interface ChatMessage {
  id: string; role: 'user' | 'assistant'; content: string; citations: Citation[]; toolsUsed: string[];
  status: 'complete' | 'error'; error: string | null; model: string | null; createdAt: string;
}
export interface AiReport {
  id: string; kind: 'player' | 'team' | 'game'; title: string; body: string; citations: Citation[]; toolsUsed: string[];
  model: string; usage: AiUsage; playerId: string | null; gameId: string | null; createdAt: string;
}

export interface FilmMoment { eventId: string; type: GameEventType; turnoverType: TurnoverType | null; source: string; gameId: string; opponent: string; date: string; gameStatus: string; period: number; clock: string; link: string | null }
export interface Film {
  player: { id: string; name: string; jerseyNumber: string }; basis: string;
  offense: { shooting: Record<'twoPoint' | 'threePoint' | 'freeThrows', { made: number; attempts: number }>; assists: number; offensiveRebounds: number; plays: FilmMoment[] };
  defense: { steals: number; blocks: number; defensiveRebounds: number; fouls: number; plays: FilmMoment[] };
  turnovers: { total: number; plays: FilmMoment[] };
  playsWithVideo: number; totalPlays: number;
}

export const useAiStatus = () => useQuery({ queryKey: ['ai', 'status'], queryFn: () => api<AiStatus>('/ai/status'), staleTime: 60_000 });

/** True only once the server confirms AI features are switched on. While loading or on error: hidden. */
export const useAiEnabled = () => useAiStatus().data?.enabled === true;

const runActive = (a?: Analysis) => !!a?.runs.some((r) => r.status === 'queued' || r.status === 'running');
export function useAnalysis(videoId: string | undefined) {
  return useQuery({
    queryKey: ['ai', 'analysis', videoId], enabled: !!videoId,
    queryFn: () => api<Analysis>(`/videos/${videoId}/analysis`),
    refetchInterval: (q) => (runActive(q.state.data) ? 2000 : false),
  });
}
export const useAiEvents = (videoId: string | undefined, live: boolean) => useQuery({
  queryKey: ['ai', 'events', videoId], enabled: !!videoId, queryFn: () => api<AiEventsResponse>(`/videos/${videoId}/ai-events`),
  refetchInterval: live ? 4000 : false,
});
export const useTracks = (videoId: string | undefined) => useQuery({
  queryKey: ['ai', 'tracks', videoId], enabled: !!videoId, queryFn: () => api<{ tracks: Track[] }>(`/videos/${videoId}/tracks`).then((r) => r.tracks),
});
export const useClips = (teamId: string | undefined, params = '') => useQuery({
  queryKey: ['clips', teamId, params], enabled: !!teamId, queryFn: () => api<{ clips: Clip[] }>(`/teams/${teamId}/clips${params}`).then((r) => r.clips),
});
export const useReels = (teamId: string | undefined) => useQuery({
  queryKey: ['reels', teamId], enabled: !!teamId, queryFn: () => api<{ reels: Reel[] }>(`/teams/${teamId}/reels`).then((r) => r.reels),
});
export const useReel = (id: string | undefined) => useQuery({
  queryKey: ['reel', id], enabled: !!id, queryFn: () => api<{ reel: ReelDetail }>(`/reels/${id}`).then((r) => r.reel),
  refetchInterval: (q) => (q.state.data && ['queued', 'rendering'].includes(q.state.data.exportStatus) ? 1500 : false),
});
export const useFilm = (playerId: string | undefined) => useQuery({
  queryKey: ['film', playerId], enabled: !!playerId, queryFn: () => api<Film>(`/players/${playerId}/film`),
});
export const useReports = (teamId: string | undefined) => useQuery({
  queryKey: ['ai', 'reports', teamId], enabled: !!teamId, queryFn: () => api<{ reports: AiReport[] }>(`/teams/${teamId}/ai/reports`).then((r) => r.reports),
});

export const EVENT_NAME: Record<string, string> = {
  FG2_MADE: '2-pt make', FG2_MISS: '2-pt miss', FG3_MADE: '3-pt make', FG3_MISS: '3-pt miss', FT_MADE: 'Free throw make', FT_MISS: 'Free throw miss',
  OREB: 'Off. rebound', DREB: 'Def. rebound', AST: 'Assist', STL: 'Steal', BLK: 'Block', TOV: 'Turnover', PF: 'Foul', OPP_SCORE: 'Opponent score',
};
export const pctText = (n: number | null) => (n === null ? '—' : `${Math.round(n * 100)}%`);
export const money = (n: number) => (n < 0.01 && n > 0 ? '<$0.01' : `$${n.toFixed(2)}`);
