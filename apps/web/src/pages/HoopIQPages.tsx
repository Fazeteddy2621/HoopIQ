import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useTeam } from '../lib/session.tsx';
import { useToast } from '../lib/toast.tsx';
import { errorMessage } from '../lib/api.ts';
import { useUploads } from '../lib/uploads.tsx';
import { formatBytes, useStorageInfo, useVideos, type ListedVideo } from '../lib/videos.ts';
import { useGameOptions } from './NotesPage.tsx';
import { ProcessingCard, ProgressBar, VideoCard } from '../components/VideoBits.tsx';
import { Icon } from '../components/Icon.tsx';
import { useAiStatus } from '../lib/ai.ts';

const inFlight = (v: ListedVideo) => v.status !== 'ready';

function StorageTile({ teamId }: { teamId: string }) {
  const s = useStorageInfo(teamId).data;
  return (
    <div className="stat-tile" data-testid="storage-tile">
      <div className="label">Video storage</div>
      <div className="value" style={{ fontSize: 24 }}>{s ? formatBytes(s.usedBytes) : '…'}</div>
      {s && <ProgressBar value={s.usedBytes / s.quotaBytes} label="Team storage used" />}
      <div className="hint">{s ? `of ${formatBytes(s.quotaBytes)} · up to ${formatBytes(s.maxVideoBytes)} per video` : ' '}</div>
    </div>
  );
}

/** HoopIQ home: upload, processing, library. Only sections that work today are shown. */
export function HoopIQPage() {
  const { team } = useTeam();
  const videos = useVideos(team?.id);
  const [q, setQ] = useState('');
  if (!team) return null;
  const list = videos.data ?? [];
  const processing = list.filter(inFlight);
  const ready = list.filter((v) => !inFlight(v));
  const shown = q ? ready.filter((v) => `${v.title} ${v.originalFilename} ${v.game?.opponent ?? ''}`.toLowerCase().includes(q.toLowerCase())) : ready;
  return (
    <div className="page">
      <div className="page-head">
        <div><div className="eyebrow">Video analysis</div><h1>HoopIQ</h1></div>
        <Link className="btn btn-primary" to="/hoopiq/upload"><Icon name="upload" />Upload video</Link>
      </div>

      <div className="grid grid-stats" style={{ marginBottom: 16 }}>
        <div className="stat-tile"><div className="label">Videos</div><div className="value">{videos.isPending ? '…' : ready.length}</div><div className="hint">ready to watch</div></div>
        <Link to="/hoopiq/processing" className="stat-tile tile-link"><div className="label">Processing Center</div><div className="value">{videos.isPending ? '…' : processing.length}</div><div className="hint">{processing.length ? 'in progress or needing attention' : 'nothing in progress'}</div></Link>
        <StorageTile teamId={team.id} />
      </div>

      <AiStatusCard />

      {processing.length > 0 && (
        <section style={{ marginBottom: 24 }}>
          <div className="card-head"><h2>In progress</h2><Link to="/hoopiq/processing">Processing Center</Link></div>
          <div style={{ display: 'grid', gap: 12 }}>{processing.slice(0, 3).map((v) => <ProcessingCard key={v.id} video={v} />)}</div>
        </section>
      )}

      <section aria-labelledby="library-h">
        <div className="card-head">
          <h2 id="library-h">Video library</h2>
          {ready.length > 4 && (
            <input className="input" style={{ maxWidth: 260 }} type="search" placeholder="Search videos" aria-label="Search videos" value={q} onChange={(e) => setQ(e.target.value)} />
          )}
        </div>
        {videos.error && <div className="alert alert-error" role="alert">{errorMessage(videos.error)}</div>}
        {!videos.isPending && !ready.length && (
          <div className="card empty">
            <h3>No videos yet</h3>
            <p>Upload a full-game recording (MP4 or MOV, any length) from your phone, iPad or camera.</p>
            <Link className="btn btn-primary" to="/hoopiq/upload">Upload video</Link>
          </div>
        )}
        <div className="video-grid">{shown.map((v) => <VideoCard key={v.id} v={v} />)}</div>
        {q && !shown.length && <p className="muted">No videos match “{q}”.</p>}
      </section>
    </div>
  );
}

export function UploadPage() {
  const { team } = useTeam();
  const toast = useToast();
  const navigate = useNavigate();
  const uploads = useUploads();
  const games = useGameOptions(team?.id);
  const storage = useStorageInfo(team?.id).data;
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [gameId, setGameId] = useState('');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const problem = useMemo(() => {
    if (!file) return '';
    if (!/\.(mp4|m4v|mov)$/i.test(file.name)) return 'Choose an MP4 or MOV recording.';
    if (storage && file.size > storage.maxVideoBytes) return `This file is ${formatBytes(file.size)}; the upload limit is ${formatBytes(storage.maxVideoBytes)}.`;
    if (storage && storage.usedBytes + file.size > storage.quotaBytes) return `Not enough team storage: ${formatBytes(storage.quotaBytes - storage.usedBytes)} left.`;
    return '';
  }, [file, storage]);

  if (!team) return null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!file || problem || !consent) return;
    setBusy(true);
    setError('');
    try {
      await uploads.start(file, { teamId: team!.id, title: title.trim() || undefined, gameId: gameId || null });
      toast('Upload started. You can keep using HoopIQ while it uploads.');
      navigate('/hoopiq/processing');
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <div className="page" style={{ maxWidth: 720 }}>
      <div className="page-head"><div><div className="eyebrow"><Link to="/hoopiq">HoopIQ</Link></div><h1>Upload video</h1></div></div>
      <form className="card" onSubmit={submit} style={{ display: 'grid', gap: 14 }}>
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        <div className="field">
          <label htmlFor="v-file">Recording</label>
          <input id="v-file" className="input" type="file" accept="video/mp4,video/quicktime,.mp4,.mov,.m4v"
            onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); if (f && !title) setTitle(f.name.replace(/\.(mp4|m4v|mov)$/i, '')); }} />
          <div className="subtle">MP4 or MOV from a phone, iPad or camera, any length (full games are fine).{storage ? ` Up to ${formatBytes(storage.maxVideoBytes)}.` : ''}</div>
          {file && !problem && <div className="subtle" data-testid="file-summary">{file.name} · {formatBytes(file.size)}</div>}
          {problem && <div className="text-danger" role="alert">{problem}</div>}
        </div>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="v-title">Title</label>
            <input id="v-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="e.g. vs Hawks, full game" />
          </div>
          <div className="field">
            <label htmlFor="v-game">Game</label>
            <select id="v-game" className="input" value={gameId} onChange={(e) => setGameId(e.target.value)}>
              <option value="">Not linked</option>
              {games.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
            </select>
          </div>
        </div>
        <label className="consent">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          <span>
            I have permission to record and upload this footage. Recordings can show minors: HoopIQ keeps them private to this team’s
            coaches, never makes them public, and uses them only for this team’s analysis.
          </span>
        </label>
        <div className="subtle">Large files upload in parts. If the connection drops, the upload waits and continues; if you close the app, choose the same file again later to continue where it stopped.</div>
        <div className="modal-actions" style={{ marginTop: 0 }}>
          <Link className="btn btn-ghost" to="/hoopiq">Cancel</Link>
          <button className="btn btn-primary" type="submit" disabled={!file || !!problem || !consent || busy}>Start upload</button>
        </div>
      </form>
    </div>
  );
}

export function ProcessingPage() {
  const { team } = useTeam();
  const videos = useVideos(team?.id);
  const { uploads } = useUploads();
  if (!team) return null;
  const list = videos.data ?? [];
  const byId = new Map(list.map((v) => [v.id, v]));
  const recentCutoff = Date.now() - 7 * 86400_000;
  const rows = list.filter((v) => v.status !== 'ready' || Date.parse(v.readyAt ?? v.createdAt) > recentCutoff);
  // Uploads started in this tab that the list has not caught up with yet.
  const orphanUploads = uploads.filter((u) => u.teamId === team.id && !byId.has(u.videoId));
  return (
    <div className="page">
      <div className="page-head">
        <div><div className="eyebrow"><Link to="/hoopiq">HoopIQ</Link></div><h1>Processing Center</h1></div>
        <Link className="btn btn-primary" to="/hoopiq/upload"><Icon name="upload" />Upload video</Link>
      </div>
      <p className="muted" style={{ marginTop: -12 }}>Processing runs on the server: you can close the app and it keeps going. Finished videos stay listed here for a week.</p>
      {videos.error && <div className="alert alert-error" role="alert">{errorMessage(videos.error)}</div>}
      <div style={{ display: 'grid', gap: 12 }}>
        {orphanUploads.map((u) => <ProcessingCard key={u.videoId} upload={u} />)}
        {rows.map((v) => <ProcessingCard key={v.id} video={v} upload={uploads.find((u) => u.videoId === v.id)} />)}
      </div>
      {!videos.isPending && !rows.length && !orphanUploads.length && (
        <div className="card empty"><h3>Nothing in progress</h3><p>Uploaded videos appear here while they upload and process.</p></div>
      )}
    </div>
  );
}

function AiStatusCard() {
  const status = useAiStatus();
  const s = status.data;
  // AI on hold: no AI status at all, just the way to Highlights.
  if (!s?.enabled) {
    return (
      <>
        <div className="card coming-soon" style={{ marginBottom: 12 }} data-testid="ai-coming-soon">
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <strong>HoopIQ AI</strong><span className="badge badge-accent">Coming in a future update</span>
          </div>
          <p className="muted" style={{ margin: '8px 0 0' }}>
            Automatic play detection from game film, player identification by jersey number, an assistant
            for questions about your team, and AI-written player and game reports will be available in a
            future update. Everything below works today.
          </p>
        </div>
        <div className="card" style={{ marginBottom: 20, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }} data-testid="highlights-card">
          <div style={{ flex: 1, minWidth: 220 }}><strong>Highlights</strong> <span className="muted">Make clips on any video (Clips tab), group them in folders, share them, and build and export reels.</span></div>
          <Link className="btn btn-ghost btn-sm" to="/hoopiq/highlights">Open Highlights</Link>
        </div>
      </>
    );
  }
  return (
    <div className="card" style={{ marginBottom: 20, display: 'grid', gap: 10 }} data-testid="ai-status">
      {status.isPending && <span className="muted">Checking AI analysis…</span>}
      {status.error && <span className="alert alert-error">Couldn’t check AI status: {errorMessage(status.error)}</span>}
      {s && (s.configured
        ? <div><strong>AI analysis is on.</strong> <span className="muted">Open a video’s “AI review” tab to analyse it. Suggestions only count after you confirm them.</span></div>
        : <div><strong>AI analysis is unavailable on this server.</strong> <span className="muted">{s.reason} Upload, playback, quarters, timestamp notes, film breakdowns and hand-made highlights all work without it.</span></div>)}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Link className="btn btn-ghost btn-sm" to="/hoopiq/highlights">Highlights</Link>
        <Link className="btn btn-ghost btn-sm" to="/hoopiq/assistant">Assistant & reports</Link>
      </div>
    </div>
  );
}
