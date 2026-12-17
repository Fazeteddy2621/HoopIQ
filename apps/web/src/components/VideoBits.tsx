import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api.ts';
import { useToast } from '../lib/toast.tsx';
import { useUploads, type ActiveUpload } from '../lib/uploads.tsx';
import {
  PIPELINE, STAGE_DETAIL, formatBytes, formatEta, formatTime, pipelineStep, posterUrl,
  type ListedVideo, type Video, type VideoJob,
} from '../lib/videos.ts';
import { shortDate } from '../lib/stats.ts';
import { ConfirmModal } from './Modal.tsx';
import { Icon } from './Icon.tsx';
import { useAiEnabled } from '../lib/ai.ts';

export function ProgressBar({ value, label, tone }: { value: number; label: string; tone?: 'danger' }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <div className={`progress ${tone === 'danger' ? 'progress-danger' : ''}`} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
      <div style={{ width: `${pct}%` }} />
    </div>
  );
}

/** The spec's processing stages. AI analysis is not part of processing: a coach starts it per video (it has a cost). */
export function Pipeline({ video, job }: { video: Pick<Video, 'status'>; job: VideoJob | null }) {
  const aiEnabled = useAiEnabled();
  const stages = PIPELINE.filter((p) => aiEnabled || !('ai' in p && p.ai));
  const current = pipelineStep(video, job);
  const idx = stages.findIndex((p) => p.key === current);
  // Processing can only fail while extracting (the upload itself never creates a failed video).
  const failedAt = current === 'failed' ? 2 : -1;
  return (
    <ol className="pipeline" aria-label="Processing stages">
      {stages.map((p, i) => {
        const isAi = 'ai' in p && p.ai;
        const state = isAi ? 'na'
          : i === failedAt ? 'failed'
          : current === 'complete' || i < idx || (failedAt > -1 && i < failedAt) ? 'done'
          : i === idx ? 'current' : 'todo';
        return (
          <li key={p.key} className={`step step-${state}`} aria-current={state === 'current' ? 'step' : undefined}>
            <span className="step-dot" aria-hidden="true" />
            <span>{p.label}{isAi && <span className="sr-only"> (not part of processing; started from the video’s AI review tab)</span>}</span>
          </li>
        );
      })}
    </ol>
  );
}

const AI_NOTE = 'Playback, thumbnails, the timeline and quarter labelling are ready. AI analysis is not run automatically: start it from the video’s AI review tab, where its cost is shown first (when AI is configured on this server).';
const READY_NOTE = 'Ready: playback, thumbnails, the timeline, quarter labelling and clips.';

/** One row in the Processing Center: an upload in this tab, an interrupted upload, or a server job. */
export function ProcessingCard({ video, upload }: { video?: ListedVideo; upload?: ActiveUpload }) {
  const aiEnabled = useAiEnabled();
  const toast = useToast();
  const qc = useQueryClient();
  const uploads = useUploads();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const title = video?.title ?? upload?.title ?? '';
  const filename = video?.originalFilename ?? upload?.filename ?? '';
  const size = video?.sizeBytes ?? upload?.size ?? 0;
  const job = video?.job ?? null;
  const uploadingHere = upload && ['starting', 'uploading', 'waiting', 'completing'].includes(upload.phase);
  const status = video?.status ?? 'uploading';

  let progress = 0;
  let detail = '';
  let tone: 'danger' | undefined;
  if (upload && (uploadingHere || upload.phase === 'error' || upload.phase === 'cancelled' || status === 'uploading')) {
    progress = upload.sentBytes / Math.max(1, upload.size);
    const eta = upload.bytesPerSec && upload.bytesPerSec > 0 ? formatEta((upload.size - upload.sentBytes) / upload.bytesPerSec) : null;
    detail = upload.phase === 'completing' ? 'Finishing upload…'
      : upload.message ?? `${formatBytes(upload.sentBytes)} of ${formatBytes(upload.size)}${upload.bytesPerSec ? ` · ${formatBytes(upload.bytesPerSec)}/s` : ''}${eta ? ` · ${eta}` : ''}`;
    if (upload.phase === 'error') tone = 'danger';
  } else if (status === 'uploading') {
    detail = 'Upload interrupted. Choose the same file to continue where it stopped.';
  } else if (status === 'failed') {
    progress = job?.progress ?? 0;
    detail = video?.error ?? job?.error ?? 'Processing failed';
    tone = 'danger';
  } else if (status === 'ready') {
    progress = 1;
    detail = 'Ready to watch';
  } else if (job) {
    progress = job.progress;
    const eta = formatEta(job.etaSeconds);
    detail = `${STAGE_DETAIL[job.stage]}${eta ? ` · ${eta}` : ''}${job.error ? ` · ${job.error}` : ''}`;
  }

  async function retry() {
    if (!video) return;
    setBusy(true);
    try {
      const r = await api<{ queueWarning: string | null }>(`/videos/${video.id}/retry`, { method: 'POST' });
      toast(r.queueWarning ?? 'Processing restarted');
      await qc.invalidateQueries({ queryKey: ['videos'] });
    } catch (e) { toast(errorMessage(e), 'error'); }
    setBusy(false);
  }

  async function onResumeFile(f: File | undefined) {
    if (!f || !video) return;
    try { await uploads.resume(f, video); } catch (e) { toast(errorMessage(e), 'error'); }
    if (fileRef.current) fileRef.current.value = '';
  }

  return (
    <article className="card proc-card" data-testid="processing-card" aria-label={title}>
      <div className="proc-head">
        <div style={{ minWidth: 0 }}>
          <h3 className="ellipsis">{video?.status === 'ready' ? <Link to={`/hoopiq/videos/${video.id}`}>{title}</Link> : title}</h3>
          <div className="subtle ellipsis">
            {filename} · {formatBytes(size)}{video?.durationMs ? ` · ${formatTime(video.durationMs)}` : ''}
            {video?.game ? ` · vs ${video.game.opponent} (${shortDate(video.game.scheduledAt)})` : ''}
          </div>
        </div>
        <div className="proc-actions">
          {uploadingHere && upload && <button className="btn btn-ghost btn-sm" onClick={() => uploads.pause(upload.videoId)}>Pause</button>}
          {video && status === 'uploading' && !uploadingHere && (
            <>
              <input ref={fileRef} type="file" accept="video/mp4,video/quicktime,.mp4,.mov,.m4v" className="sr-only" aria-label={`Choose ${filename} to resume`}
                onChange={(e) => void onResumeFile(e.target.files?.[0])} />
              <button className="btn btn-primary btn-sm" onClick={() => fileRef.current?.click()}>Resume upload</button>
            </>
          )}
          {video && status === 'failed' && <button className="btn btn-primary btn-sm" onClick={retry} disabled={busy}>Retry</button>}
          {video && status === 'ready' && <Link className="btn btn-ghost btn-sm" to={`/hoopiq/videos/${video.id}`}>Watch</Link>}
          {video && <button className="btn btn-ghost btn-sm icon-btn" aria-label={`Delete ${title}`} onClick={() => setDeleting(true)}><Icon name="trash" /></button>}
        </div>
      </div>
      <Pipeline video={{ status }} job={job} />
      <ProgressBar value={progress} label={`${title} progress`} tone={tone} />
      <div className={`proc-detail ${tone === 'danger' ? 'text-danger' : ''}`} role={tone === 'danger' ? 'alert' : undefined}>{detail}</div>
      {status === 'ready' && <p className="subtle" style={{ margin: '6px 0 0' }}>{aiEnabled ? AI_NOTE : READY_NOTE}</p>}
      {deleting && video && <DeleteVideoModal video={video} onClose={() => setDeleting(false)} />}
    </article>
  );
}

export function DeleteVideoModal({ video, onClose, onDeleted }: { video: Pick<Video, 'id' | 'title'>; onClose: () => void; onDeleted?: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const uploads = useUploads();
  const [busy, setBusy] = useState(false);
  return (
    <ConfirmModal title={`Delete “${video.title}”?`} danger confirmLabel="Delete video" busy={busy} onClose={onClose}
      body={(
        <>
          <p>This permanently deletes the original recording from HoopIQ storage, along with its thumbnails, playback copy, quarter labels and any upload in progress. It can’t be undone.</p>
          <p>Notes written on this video are kept, but they lose their link to the video timestamp. Tracked game statistics are not affected.</p>
        </>
      )}
      onConfirm={async () => {
        setBusy(true);
        try {
          uploads.dismiss(video.id);
          const r = await api<{ notesUnlinked: number }>(`/videos/${video.id}`, { method: 'DELETE', body: { confirm: true } });
          toast(r.notesUnlinked ? `Video deleted. ${r.notesUnlinked} note${r.notesUnlinked === 1 ? '' : 's'} kept.` : 'Video deleted');
          qc.removeQueries({ queryKey: ['videos', 'detail', video.id] });
          await qc.invalidateQueries({ queryKey: ['videos'] });
          onDeleted?.();
          onClose();
        } catch (e) {
          toast(errorMessage(e), 'error');
          setBusy(false);
        }
      }} />
  );
}

export function VideoCard({ v }: { v: ListedVideo }) {
  const navigate = useNavigate();
  const ready = v.status === 'ready';
  return (
    <article className="video-card" data-testid="video-card">
      <button className="video-thumb" onClick={() => navigate(ready ? `/hoopiq/videos/${v.id}` : '/hoopiq/processing')} aria-label={ready ? `Watch ${v.title}` : `${v.title}: view processing`}>
        {v.hasPoster ? <img src={posterUrl(v)} alt="" loading="lazy" /> : <span className="video-thumb-empty"><Icon name="hoopiq" size={28} /></span>}
        {v.durationMs ? <span className="video-duration">{formatTime(v.durationMs)}</span> : null}
        {!ready && <span className={`badge ${v.status === 'failed' ? 'badge-live' : 'badge-warn'} video-state`}>{v.status === 'uploading' ? 'Uploading' : v.status === 'failed' ? 'Failed' : 'Processing'}</span>}
      </button>
      <div className="video-meta">
        <div className="ellipsis" style={{ fontWeight: 600 }}>{v.title}</div>
        <div className="subtle ellipsis">
          {v.game ? `vs ${v.game.opponent} · ${shortDate(v.game.scheduledAt)}` : 'No game linked'} · {formatBytes(v.sizeBytes)}
        </div>
      </div>
    </article>
  );
}
