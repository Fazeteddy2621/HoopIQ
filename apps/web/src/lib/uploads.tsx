import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from './api.ts';
import { sha256Hex } from './sha256.ts';
import type { UploadInfo, Video } from './videos.ts';

/**
 * Upload manager. Lives above the router, so uploads keep going while the coach moves around
 * the app. Files go up in checksummed parts, a few at a time; failed parts are retried with
 * backoff, and a lost connection pauses the upload until the device is back online.
 *
 * If the page is closed, the server keeps every part it received. Choosing the same file again
 * (from the Processing Center, or by uploading it again) sends only the missing parts.
 */

export type UploadPhase = 'starting' | 'uploading' | 'waiting' | 'completing' | 'done' | 'error' | 'cancelled';
export interface ActiveUpload {
  videoId: string;
  teamId: string;
  title: string;
  filename: string;
  size: number;
  sentBytes: number;
  phase: UploadPhase;
  message?: string;
  bytesPerSec?: number;
}

interface StartMeta { teamId: string; title?: string; gameId?: string | null }
interface Ctx {
  uploads: ActiveUpload[];
  /** Create (or transparently resume) an upload for this file. Resolves with the video id once sending has started. */
  start(file: File, meta: StartMeta): Promise<string>;
  /** Resume an interrupted upload of `video` with a re-selected file. */
  resume(file: File, video: Pick<Video, 'id' | 'teamId' | 'title' | 'originalFilename' | 'sizeBytes'>): Promise<void>;
  /** Stop sending (parts already received stay on the server, so it can be resumed). */
  pause(videoId: string): void;
  dismiss(videoId: string): void;
}

const UploadCtx = createContext<Ctx | null>(null);
const CONCURRENCY = 3;
const MAX_TRIES = 6;

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((res, rej) => {
  const t = setTimeout(res, ms);
  signal.addEventListener('abort', () => { clearTimeout(t); rej(new DOMException('Aborted', 'AbortError')); }, { once: true });
});
const whenOnline = (signal: AbortSignal) => new Promise<void>((res, rej) => {
  if (navigator.onLine) return res();
  const on = () => { window.removeEventListener('online', on); res(); };
  window.addEventListener('online', on);
  signal.addEventListener('abort', () => { window.removeEventListener('online', on); rej(new DOMException('Aborted', 'AbortError')); }, { once: true });
});
const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';

export function UploadProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [uploads, setUploads] = useState<ActiveUpload[]>([]);
  const controllers = useRef(new Map<string, AbortController>());

  const patch = useCallback((videoId: string, p: Partial<ActiveUpload>) => {
    setUploads((list) => list.map((u) => (u.videoId === videoId ? { ...u, ...p } : u)));
  }, []);

  const active = uploads.some((u) => ['starting', 'uploading', 'waiting', 'completing'].includes(u.phase));

  // Warn before closing the tab mid-upload, and keep the screen awake so the device does not sleep.
  useEffect(() => {
    if (!active) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    let lock: { release(): Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } };
    nav.wakeLock?.request('screen').then((l) => { lock = l; }, () => {});
    return () => { window.removeEventListener('beforeunload', warn); void lock?.release().catch(() => {}); };
  }, [active]);

  const run = useCallback(async (file: File, videoId: string, info: UploadInfo) => {
    const ctrl = new AbortController();
    controllers.current.get(videoId)?.abort();
    controllers.current.set(videoId, ctrl);
    const { signal } = ctrl;
    const done = new Set(info.uploadedParts);
    const partBytes = (n: number) => Math.min(info.partSize, file.size - (n - 1) * info.partSize);
    let sent = [...done].reduce((a, n) => a + partBytes(n), 0);
    const todo: number[] = [];
    for (let n = 1; n <= info.partCount; n++) if (!done.has(n)) todo.push(n);
    const samples: { t: number; bytes: number }[] = [{ t: performance.now(), bytes: sent }];
    patch(videoId, { phase: 'uploading', sentBytes: sent, message: undefined });

    const sendPart = async (n: number) => {
      const blob = file.slice((n - 1) * info.partSize, (n - 1) * info.partSize + partBytes(n));
      const buf = await blob.arrayBuffer();
      const hash = await sha256Hex(buf);
      for (let attempt = 1; ; attempt++) {
        await whenOnline(signal);
        try {
          const res = await fetch(`/api/videos/${videoId}/parts/${n}`, {
            method: 'PUT', body: buf, signal, credentials: 'same-origin',
            headers: { 'content-type': 'application/octet-stream', 'x-part-sha256': hash },
          });
          if (res.ok) break;
          const body = await res.json().catch(() => ({})) as { message?: string; error?: string };
          // Damaged in transit or a server hiccup: send it again. Anything else is final.
          const retryable = res.status >= 500 || res.status === 429 || body.error === 'checksum_mismatch';
          if (!retryable || attempt >= MAX_TRIES) throw new ApiError(res.status, body.message ?? `Upload failed (${res.status})`, body.error);
        } catch (e) {
          if (isAbort(e) || e instanceof ApiError) throw e;
          if (attempt >= MAX_TRIES && navigator.onLine) throw new ApiError(0, 'The connection keeps dropping. Resume the upload when your connection is stable.', 'network');
          if (!navigator.onLine) patch(videoId, { phase: 'waiting', message: 'Waiting for a connection…' });
        }
        await sleep(Math.min(16000, 1000 * 2 ** (attempt - 1)), signal);
        patch(videoId, { phase: 'uploading', message: undefined });
      }
      sent += buf.byteLength;
      const now = performance.now();
      samples.push({ t: now, bytes: sent });
      while (samples.length > 2 && now - samples[0]!.t > 15000) samples.shift();
      const first = samples[0]!;
      const rate = now > first.t ? ((sent - first.bytes) / (now - first.t)) * 1000 : undefined;
      patch(videoId, { sentBytes: sent, bytesPerSec: rate });
    };

    try {
      const workers = Array.from({ length: Math.min(CONCURRENCY, todo.length) }, async () => {
        for (let n = todo.shift(); n !== undefined; n = todo.shift()) await sendPart(n);
      });
      await Promise.all(workers);
      patch(videoId, { phase: 'completing', message: undefined });
      const r = await api<{ queueWarning: string | null }>(`/videos/${videoId}/complete`, { method: 'POST' });
      patch(videoId, { phase: 'done', sentBytes: file.size, message: r.queueWarning ?? undefined });
    } catch (e) {
      ctrl.abort();
      if (isAbort(e)) patch(videoId, { phase: 'cancelled', message: 'Paused. Choose the file again to continue.' });
      else patch(videoId, { phase: 'error', message: e instanceof Error ? e.message : 'Upload failed' });
    } finally {
      if (controllers.current.get(videoId) === ctrl) controllers.current.delete(videoId);
      void qc.invalidateQueries({ queryKey: ['videos'] });
    }
  }, [patch, qc]);

  const track = useCallback((u: ActiveUpload) => {
    setUploads((list) => [u, ...list.filter((x) => x.videoId !== u.videoId)]);
  }, []);

  const start = useCallback(async (file: File, meta: StartMeta) => {
    const r = await api<{ video: Video; upload: UploadInfo; resumed: boolean }>(`/teams/${meta.teamId}/videos`, {
      method: 'POST',
      body: { filename: file.name, size: file.size, contentType: file.type, lastModified: file.lastModified, title: meta.title || undefined, gameId: meta.gameId ?? null, consent: true },
    });
    track({ videoId: r.video.id, teamId: meta.teamId, title: r.video.title, filename: file.name, size: file.size, sentBytes: 0, phase: 'starting' });
    void qc.invalidateQueries({ queryKey: ['videos'] });
    void run(file, r.video.id, r.upload);
    return r.video.id;
  }, [qc, run, track]);

  const resume = useCallback(async (file: File, video: Pick<Video, 'id' | 'teamId' | 'title' | 'originalFilename' | 'sizeBytes'>) => {
    if (file.size !== video.sizeBytes) throw new Error(`That file is a different size from “${video.originalFilename}”. Choose the original recording.`);
    const detail = await api<{ upload: UploadInfo | null }>(`/videos/${video.id}`);
    if (!detail.upload) throw new Error('This upload has already finished.');
    if (detail.upload.firstPartSha256) {
      const head = await file.slice(0, Math.min(detail.upload.partSize, file.size)).arrayBuffer();
      if ((await sha256Hex(head)) !== detail.upload.firstPartSha256) {
        throw new Error(`That isn’t the same file as “${video.originalFilename}”. Choose the original recording.`);
      }
    }
    track({ videoId: video.id, teamId: video.teamId, title: video.title, filename: file.name, size: file.size, sentBytes: 0, phase: 'starting' });
    void run(file, video.id, detail.upload);
  }, [run, track]);

  const pause = useCallback((videoId: string) => { controllers.current.get(videoId)?.abort(); }, []);
  const dismiss = useCallback((videoId: string) => {
    controllers.current.get(videoId)?.abort();
    setUploads((list) => list.filter((u) => u.videoId !== videoId));
  }, []);

  const value = useMemo(() => ({ uploads, start, resume, pause, dismiss }), [uploads, start, resume, pause, dismiss]);
  return <UploadCtx.Provider value={value}>{children}</UploadCtx.Provider>;
}

export function useUploads() {
  const v = useContext(UploadCtx);
  if (!v) throw new Error('useUploads outside UploadProvider');
  return v;
}
