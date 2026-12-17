import { useQuery } from '@tanstack/react-query';
import { api } from './api.ts';
import type { Clip } from './ai.ts';

export interface Folder { id: string; teamId: string; name: string; createdAt: string; updatedAt: string; clipCount?: number; durationMs?: number }
export interface FolderDetail extends Folder { clips: Clip[] }
export type ShareStatus = 'queued' | 'rendering' | 'ready' | 'failed';
export interface ShareLink {
  id: string; token: string; kind: 'clip' | 'folder'; clipId: string | null; folderId: string | null; title: string;
  status: ShareStatus; progress: number; error: string | null; durationMs: number; expiresAt: string; revokedAt: string | null;
  createdAt: string; active: boolean; path: string; items: { clipId: string; title: string }[];
}
export const SHARE_EXPIRY = [{ days: 1, label: '1 day' }, { days: 7, label: '7 days' }, { days: 30, label: '30 days' }] as const;

export const useFolders = (teamId: string | undefined) => useQuery({
  queryKey: ['folders', teamId], enabled: !!teamId, queryFn: () => api<{ folders: Folder[] }>(`/teams/${teamId}/folders`).then((r) => r.folders),
});
export const useFolder = (id: string | undefined) => useQuery({
  queryKey: ['folder', id], enabled: !!id, queryFn: () => api<{ folder: FolderDetail }>(`/folders/${id}`).then((r) => r.folder),
});
/** Coaches only (viewers cannot make or see links). Refreshes while a link's video is still rendering. */
export const useShares = (teamId: string | undefined, enabled = true) => useQuery({
  queryKey: ['shares', teamId], enabled: !!teamId && enabled,
  queryFn: () => api<{ shares: ShareLink[] }>(`/teams/${teamId}/shares`).then((r) => r.shares),
  refetchInterval: (q) => (q.state.data?.some((s) => s.active && (s.status === 'queued' || s.status === 'rendering')) ? 1500 : false),
});
export const shareUrl = (s: Pick<ShareLink, 'path'>) => `${window.location.origin}${s.path}`;
export const expiryText = (iso: string) => {
  const ms = Date.parse(iso) - Date.now();
  if (ms <= 0) return 'Expired';
  const h = Math.round(ms / 3_600_000);
  return h < 48 ? `Expires in ${Math.max(1, h)} h` : `Expires in ${Math.round(h / 24)} days`;
};
