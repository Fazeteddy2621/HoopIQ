import { useQuery } from '@tanstack/react-query';
import type { GameEventType, TurnoverType, NOTE_CATEGORIES } from '@hoopiq/shared';

type NoteCategory = (typeof NOTE_CATEGORIES)[number];
import { api } from './api.ts';

export type VideoStatus = 'uploading' | 'queued' | 'processing' | 'ready' | 'failed';
export type JobStage = 'queued' | 'storing' | 'probing' | 'thumbnails' | 'segments' | 'proxy' | 'breaks' | 'complete';

export interface SpriteInfo { intervalMs: number; count: number; cols: number; rows: number; width: number; height: number }
export interface BreakSuggestion { startMs: number; endMs: number; signals: ('black' | 'frozen' | 'silent')[] }

export interface VideoJob {
  id: string; videoId: string; status: 'queued' | 'running' | 'complete' | 'failed'; stage: JobStage;
  progress: number; etaSeconds: number | null; error: string | null; attempts: number;
  queuedAt: string; startedAt: string | null; finishedAt: string | null;
}

export interface Video {
  id: string; teamId: string; gameId: string | null; title: string; originalFilename: string; contentType: string;
  sizeBytes: number; fileLastModified: number | null; partSize: number; partCount: number; status: VideoStatus;
  sprite: SpriteInfo | null; durationMs: number | null; width: number | null; height: number | null;
  videoCodec: string | null; audioCodec: string | null; fps: number | null; recordedAt: string | null; videoStartAt: string | null;
  breakSuggestions: BreakSuggestion[] | null; error: string | null; consentAt: string; uploadedAt: string | null;
  readyAt: string | null; version: number; createdAt: string; updatedAt: string;
  hasPoster: boolean; hasSprite: boolean; hasPlaybackCopy: boolean; stored: boolean;
}

export interface ListedVideo extends Video {
  game: { opponent: string; scheduledAt: string } | null;
  job: VideoJob | null;
}

export interface UploadInfo { partSize: number; partCount: number; uploadedParts: number[]; firstPartSha256: string | null }

export interface VideoPeriod { videoId: string; period: number; startMs: number; endMs: number | null }

export interface VideoDetail {
  video: Video; role: 'owner' | 'coach' | 'viewer'; job: VideoJob | null; periods: VideoPeriod[]; segmentCount: number;
  game: { id: string; opponent: string; scheduledAt: string; status: string; startedAt: string | null } | null;
  upload: UploadInfo | null;
}

export interface TimelineEvent {
  id: string; type: GameEventType; playerId: string | null; team: 'us' | 'opp' | null; value: number | null;
  turnoverType: TurnoverType | null; period: number; clockMs: number; recordedAt: string; videoMs: number;
  placement: 'video' | 'aligned';
}
export interface TimelineNote { id: string; body: string; category: NoteCategory; playerId: string | null; videoMs: number; noteDate: string; version: number }
export interface Timeline {
  videoStartAt: string | null; durationMs: number | null; periods: VideoPeriod[]; breakSuggestions: BreakSuggestion[];
  events: TimelineEvent[]; eventsOutsideVideo: number; notes: TimelineNote[];
}

export interface StorageInfo { usedBytes: number; quotaBytes: number; maxVideoBytes: number; partSize: number; driver: 'local' | 's3' }

const busy = (s: VideoStatus) => s === 'queued' || s === 'processing';

/** Team videos. Polls while anything is being processed (job status lives in the database). */
export function useVideos(teamId: string | undefined) {
  return useQuery({
    queryKey: ['videos', teamId],
    enabled: !!teamId,
    queryFn: () => api<{ videos: ListedVideo[] }>(`/teams/${teamId}/videos`).then((r) => r.videos),
    refetchInterval: (q) => (q.state.data?.some((v) => busy(v.status)) ? 2000 : false),
  });
}

export function useVideo(id: string | undefined) {
  return useQuery({
    queryKey: ['videos', 'detail', id],
    enabled: !!id,
    queryFn: () => api<VideoDetail>(`/videos/${id}`),
    refetchInterval: (q) => (q.state.data && busy(q.state.data.video.status) ? 2000 : false),
  });
}

export function useTimeline(id: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ['videos', 'timeline', id],
    enabled: !!id && enabled,
    queryFn: () => api<Timeline>(`/videos/${id}/timeline`),
  });
}

export function useStorageInfo(teamId: string | undefined) {
  return useQuery({
    queryKey: ['videos', 'storage', teamId],
    enabled: !!teamId,
    queryFn: () => api<StorageInfo>(`/teams/${teamId}/storage`),
  });
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

/** 1:02:03 / 4:05 (video timestamps). */
export function formatTime(ms: number | null | undefined) {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

export function formatEta(sec: number | null) {
  if (sec == null) return null;
  if (sec < 60) return 'less than a minute left';
  const m = Math.round(sec / 60);
  return m < 60 ? `about ${m} min left` : `about ${Math.floor(m / 60)} h ${m % 60} min left`;
}

/**
 * The Processing Center's stages (spec §30). "Extracting video" covers storing, metadata,
 * thumbnails, segments, playback copy and break detection. The AI stages are greyed out here:
 * AI analysis is started separately, per video and range, by a coach (see components/AiReview.tsx).
 */
export const PIPELINE = [
  { key: 'uploading', label: 'Uploading' },
  { key: 'queued', label: 'Queued' },
  { key: 'extracting', label: 'Extracting video' },
  { key: 'analyzing', label: 'Analyzing footage', ai: true },
  { key: 'combining', label: 'Combining results', ai: true },
  { key: 'report', label: 'Generating report', ai: true },
  { key: 'complete', label: 'Complete' },
] as const;

export const STAGE_DETAIL: Record<JobStage, string> = {
  queued: 'Waiting for the video worker',
  storing: 'Saving the original recording',
  probing: 'Reading video details',
  thumbnails: 'Creating thumbnails',
  segments: 'Dividing into segments',
  proxy: 'Making a browser playback copy',
  breaks: 'Looking for possible quarter breaks',
  complete: 'Complete',
};

export function pipelineStep(v: { status: VideoStatus }, job: VideoJob | null): (typeof PIPELINE)[number]['key'] | 'failed' {
  if (v.status === 'uploading') return 'uploading';
  if (v.status === 'failed') return 'failed';
  if (v.status === 'ready') return 'complete';
  if (!job || job.status === 'queued' && job.stage === 'queued') return 'queued';
  return 'extracting';
}

export const posterUrl = (v: { id: string; updatedAt: string }) => `/api/videos/${v.id}/poster.jpg?v=${encodeURIComponent(v.updatedAt)}`;
export const streamUrl = (id: string) => `/api/videos/${id}/stream`;
