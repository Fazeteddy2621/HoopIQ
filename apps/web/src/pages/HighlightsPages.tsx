import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError, errorMessage } from '../lib/api.ts';
import { useTeam } from '../lib/session.tsx';
import { useToast } from '../lib/toast.tsx';
import { formatTime, streamUrl } from '../lib/videos.ts';
import { useAiEnabled, useClips, useReels, useReel, REEL_KINDS, REEL_KIND_LABEL, type Clip, type ReelKind, type ReelItem } from '../lib/ai.ts';
import { useGameOptions, usePlayerOptions } from './NotesPage.tsx';
import { ConfirmModal } from '../components/Modal.tsx';
import { ProgressBar } from '../components/VideoBits.tsx';
import { Icon } from '../components/Icon.tsx';
import { ClipActions, FoldersSection, SharedLinks } from '../components/ClipShare.tsx';

const CATEGORY_LABEL: Record<Clip['category'], string> = { offense: 'Offense', defense: 'Defense', hustle: 'Hustle', other: 'Other' };
const clipLink = (c: Pick<Clip, 'videoId' | 'startMs'>) => `/hoopiq/videos/${c.videoId}?t=${c.startMs}`;

export function HighlightsPage() {
  const { team } = useTeam();
  const role = team?.role;
  const reels = useReels(team?.id);
  const [filter, setFilter] = useState<'all' | 'verified' | 'unverified'>('all');
  const aiEnabled = useAiEnabled();
  const clips = useClips(team?.id, filter === 'all' || !aiEnabled ? '' : `?verified=${filter === 'verified'}`);
  const players = usePlayerOptions(team?.id);
  const name = new Map(players.map((p) => [p.id, p.label]));
  const canEdit = role !== 'viewer';
  if (!team) return null;
  return (
    <div className="page" style={{ maxWidth: 980 }}>
      <div className="page-head"><div><div className="eyebrow"><Link to="/hoopiq">HoopIQ</Link></div><h1>Highlights</h1></div></div>
      {canEdit && <CreateReel teamId={team.id} />}

      <section style={{ marginTop: 24 }} aria-labelledby="reels-h">
        <div className="card-head"><h2 id="reels-h">Reels</h2></div>
        {reels.isPending && <p className="muted">Loading…</p>}
        {reels.error && <div className="alert alert-error" role="alert">{errorMessage(reels.error)}</div>}
        {reels.data?.length === 0 && <p className="muted">No reels yet. Build one from your clips above.</p>}
        <ul className="list" data-testid="reels">
          {reels.data?.map((r) => (
            <li key={r.id}>
              <Link to={`/hoopiq/highlights/${r.id}`} className="list-row">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <strong>{r.title}</strong>
                  <div className="subtle">{REEL_KIND_LABEL[r.kind]} · {r.playerId ? name.get(r.playerId) ?? 'Player' : 'Team'} · {r.clipCount ?? 0} clip{r.clipCount === 1 ? '' : 's'} · {formatTime(r.durationMs)}</div>
                </div>
                {r.exportStatus === 'ready' && !r.exportStale && <span className="badge badge-accent">Exported</span>}
                {r.exportStale && <span className="badge">Changed since export</span>}
                {(r.exportStatus === 'queued' || r.exportStatus === 'rendering') && <span className="badge">Exporting…</span>}
                {r.exportStatus === 'failed' && <span className="badge badge-warn">Export failed</span>}
                <Icon name="chevron" />
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <FoldersSection teamId={team.id} canEdit={canEdit} />

      <section style={{ marginTop: 24 }} aria-labelledby="clips-h">
        <div className="card-head"><h2 id="clips-h">Clips</h2></div>
        {aiEnabled
          ? <p className="subtle">Clips come from plays you confirmed, clips you made on a video, and — marked “Unconfirmed” — AI suggestions nobody has reviewed yet. Player reels use confirmed clips only.</p>
          : <p className="subtle">Make clips on any video’s Clips tab. Tag a player to include the clip in that player’s reels.</p>}
        {aiEnabled && <div className="chip-row" role="group" aria-label="Filter clips">
          {(['all', 'verified', 'unverified'] as const).map((f) => (
            <button key={f} className="chip" aria-pressed={filter === f} onClick={() => setFilter(f)}>{f === 'all' ? 'All' : f === 'verified' ? 'Confirmed' : 'Unconfirmed'}</button>
          ))}
        </div>}
        {clips.data?.length === 0 && <p className="muted">No clips yet. Open a video and use its Clips tab to make one.</p>}
        <ul className="list" data-testid="clips">
          {clips.data?.map((c) => (
            <li key={c.id} className="list-row">
              <Link to={clipLink(c)} style={{ display: 'flex', gap: 12, alignItems: 'center', flex: 1, minWidth: 0 }}>
                <span className="num subtle" style={{ width: 52 }}>{formatTime(c.endMs - c.startMs)}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <strong>{c.title}</strong>
                  <div className="subtle">{CATEGORY_LABEL[c.category]} · {c.videoTitle}{c.opponent ? ` · vs ${c.opponent}` : ''}</div>
                </div>
                {!c.verified && <span className="badge badge-warn">Unconfirmed</span>}
              </Link>
              {canEdit && <ClipActions teamId={team.id} clip={c} />}
            </li>
          ))}
        </ul>
      </section>
      {canEdit && <SharedLinks teamId={team.id} />}
    </div>
  );
}

function CreateReel({ teamId }: { teamId: string }) {
  const aiEnabled = useAiEnabled();
  const players = usePlayerOptions(teamId);
  const games = useGameOptions(teamId);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const [kind, setKind] = useState<ReelKind>('best');
  const [playerId, setPlayerId] = useState('');
  const [gameId, setGameId] = useState('');
  const [unverified, setUnverified] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api<{ reel: { id: string }; omitted: number }>(`/teams/${teamId}/reels`, {
        body: { kind, playerId: playerId || null, gameId: kind === 'complete_game' ? gameId || null : null, includeUnverified: aiEnabled && !playerId && unverified },
      });
      await qc.invalidateQueries({ queryKey: ['reels'] });
      if (r.omitted) toast(`${r.omitted} more clip${r.omitted === 1 ? '' : 's'} left out to keep the reel under the length limit`);
      navigate(`/hoopiq/highlights/${r.reel.id}`);
    } catch (err) { setError(errorMessage(err)); }
    setBusy(false);
  }
  return (
    <form className="card" onSubmit={create} style={{ display: 'grid', gap: 10 }} aria-labelledby="new-reel-h">
      <h2 id="new-reel-h" style={{ margin: 0 }}>New reel</h2>
      <div className="form-row">
        <label className="field"><span>Type</span>
          <select className="input" value={kind} onChange={(e) => setKind(e.target.value as ReelKind)}>
            {REEL_KINDS.map((k) => <option key={k} value={k}>{REEL_KIND_LABEL[k]}</option>)}
          </select>
        </label>
        <label className="field"><span>Player</span>
          <select className="input" value={playerId} onChange={(e) => setPlayerId(e.target.value)}>
            <option value="">Whole team</option>
            {players.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </label>
        {kind === 'complete_game' && (
          <label className="field"><span>Game</span>
            <select className="input" required value={gameId} onChange={(e) => setGameId(e.target.value)}>
              <option value="">Choose a game</option>
              {games.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
            </select>
          </label>
        )}
      </div>
      {aiEnabled && !playerId && <label className="check"><input type="checkbox" checked={unverified} onChange={(e) => setUnverified(e.target.checked)} /> Include unconfirmed AI clips</label>}
      <p className="subtle" style={{ margin: 0 }}>{kind === 'custom' ? 'Starts empty — add clips yourself.' : 'Clips are picked from what is in your library; you can reorder, trim and remove them next.'}</p>
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      <div><button className="btn btn-primary" disabled={busy}><Icon name="plus" />Create reel</button></div>
    </form>
  );
}

type Draft = { clipId: string; startMs: number; endMs: number; clip: Clip; videoTitle: string; videoDurationMs: number | null };

export function ReelEditorPage() {
  const { id } = useParams();
  const { team } = useTeam();
  const role = team?.role;
  const q = useReel(id);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const canEdit = role !== 'viewer';
  const [title, setTitle] = useState('');
  const [items, setItems] = useState<Draft[]>([]);
  const [loadedVersion, setLoadedVersion] = useState(0);
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<number | null>(null);
  const reel = q.data;

  useEffect(() => {
    if (reel && reel.version !== loadedVersion) {
      setTitle(reel.title);
      setItems(reel.items.map((i: ReelItem) => ({ clipId: i.clipId, startMs: i.startMs, endMs: i.endMs, clip: i.clip, videoTitle: i.videoTitle, videoDurationMs: i.videoDurationMs })));
      setLoadedVersion(reel.version);
    }
  }, [reel, loadedVersion]);

  if (q.isPending) return <div className="page"><p className="muted">Loading reel…</p></div>;
  if (q.error || !reel) return <div className="page empty"><h3>Reel not found</h3><p>{errorMessage(q.error)}</p><Link to="/hoopiq/highlights">Back to Highlights</Link></div>;

  const dirty = title !== reel.title || JSON.stringify(items.map((i) => [i.clipId, i.startMs, i.endMs])) !== JSON.stringify(reel.items.map((i) => [i.clipId, i.startMs, i.endMs]));
  const total = items.reduce((n, i) => n + i.endMs - i.startMs, 0);
  const move = (i: number, d: number) => setItems((xs) => { const ys = xs.slice(); [ys[i], ys[i + d]] = [ys[i + d]!, ys[i]!]; return ys; });
  const patch = (i: number, p: Partial<Draft>) => setItems((xs) => xs.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const exporting = reel.exportStatus === 'queued' || reel.exportStatus === 'rendering';

  async function save() {
    setBusy(true);
    setError('');
    try {
      await api(`/reels/${reel!.id}`, { method: 'PUT', body: { version: reel!.version, title, items: items.map((i) => ({ clipId: i.clipId, startMs: i.startMs, endMs: i.endMs })) } });
      await qc.invalidateQueries({ queryKey: ['reel', reel!.id] });
      await qc.invalidateQueries({ queryKey: ['reels'] });
      toast('Reel saved');
    } catch (e) {
      setError(e instanceof ApiError && e.status === 409 ? `${e.message} Reload to see the latest version.` : errorMessage(e));
    }
    setBusy(false);
  }
  async function exportReel() {
    setBusy(true);
    try {
      const r = await api<{ queueWarning?: string | null }>(`/reels/${reel!.id}/export`, { method: 'POST' });
      if (r.queueWarning) toast(r.queueWarning, 'error');
      await qc.invalidateQueries({ queryKey: ['reel', reel!.id] });
    } catch (e) { toast(errorMessage(e), 'error'); }
    setBusy(false);
  }
  async function remove() {
    setBusy(true);
    try {
      await api(`/reels/${reel!.id}`, { method: 'DELETE', body: { confirm: true } });
      await qc.invalidateQueries({ queryKey: ['reels'] });
      navigate('/hoopiq/highlights');
    } catch (e) { toast(errorMessage(e), 'error'); setBusy(false); }
  }

  return (
    <div className="page" style={{ maxWidth: 980 }}>
      <div className="page-head">
        <div><div className="eyebrow"><Link to="/hoopiq/highlights">Highlights</Link></div><h1>{reel.title}</h1></div>
      </div>
      <div className="reel-layout">
        <div>
          <ReelPreview items={items} index={preview} onIndex={setPreview} />
          <div className="card" style={{ marginTop: 12, display: 'grid', gap: 8 }} data-testid="reel-export">
            <div className="subtle num">{items.length} clip{items.length === 1 ? '' : 's'} · {formatTime(total)}</div>
            {exporting && <ProgressBar value={reel.exportProgress} label="Export progress" />}
            {reel.exportStatus === 'failed' && <div className="alert alert-error" role="alert">Export failed: {reel.exportError}</div>}
            {reel.exportStale && !exporting && <div className="alert alert-info">The reel changed since it was exported. Export again to update the file.</div>}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {canEdit && <button className="btn btn-primary btn-sm" onClick={exportReel} disabled={busy || exporting || dirty || !items.length} title={dirty ? 'Save your changes first' : undefined}>{exporting ? 'Exporting…' : reel.hasExport ? 'Export again' : 'Export MP4'}</button>}
              {reel.hasExport && reel.exportStatus === 'ready' && <a className="btn btn-ghost btn-sm" href={`/api/reels/${reel.id}/download`} download><Icon name="download" />Download MP4</a>}
            </div>
          </div>
        </div>
        <div style={{ display: 'grid', gap: 12, alignContent: 'start' }}>
          {canEdit && <label className="field"><span>Title</span><input className="input" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} /></label>}
          <ol className="ai-list" data-testid="reel-items">
            {items.map((it, i) => {
              const maxEnd = it.videoDurationMs ?? it.clip.endMs + 60_000;
              return (
                <li key={`${it.clipId}-${i}`} className="ai-row" aria-current={preview === i ? 'true' : undefined}>
                  <div className="ai-row-main">
                    <span className="num subtle">{i + 1}</span>
                    <strong style={{ flex: 1, minWidth: 0 }}>{it.clip.title}</strong>
                    {!it.clip.verified && <span className="badge badge-warn">Unconfirmed</span>}
                    <button className="btn btn-ghost btn-sm icon-btn" onClick={() => setPreview(i)} aria-label={`Preview clip ${i + 1}`}><Icon name="play" /></button>
                  </div>
                  <div className="subtle">{it.videoTitle} · {formatTime(it.startMs)}–{formatTime(it.endMs)} ({formatTime(it.endMs - it.startMs)})</div>
                  {canEdit && (
                    <div className="ai-row-actions">
                      <label className="field-inline">Start <input className="input input-sm num" type="number" step={0.5} min={0} value={it.startMs / 1000}
                        onChange={(e) => patch(i, { startMs: Math.max(0, Math.round(Number(e.target.value) * 1000)) })} aria-label={`Clip ${i + 1} start, seconds`} style={{ width: 80 }} /></label>
                      <label className="field-inline">End <input className="input input-sm num" type="number" step={0.5} min={0} max={maxEnd / 1000} value={it.endMs / 1000}
                        onChange={(e) => patch(i, { endMs: Math.min(maxEnd, Math.round(Number(e.target.value) * 1000)) })} aria-label={`Clip ${i + 1} end, seconds`} style={{ width: 80 }} /></label>
                      <button className="btn btn-ghost btn-sm" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move clip ${i + 1} up`}>↑</button>
                      <button className="btn btn-ghost btn-sm" onClick={() => move(i, 1)} disabled={i === items.length - 1} aria-label={`Move clip ${i + 1} down`}>↓</button>
                      <button className="btn btn-ghost btn-sm icon-btn" onClick={() => setItems((xs) => xs.filter((_, j) => j !== i))} aria-label={`Remove clip ${i + 1}`}><Icon name="trash" /></button>
                    </div>
                  )}
                  {it.endMs <= it.startMs && <div className="alert alert-error">End must be after start.</div>}
                </li>
              );
            })}
          </ol>
          {!items.length && <p className="muted">This reel has no clips.</p>}
          {canEdit && (adding
            ? <AddClips teamId={team!.id} playerOnly={!!reel.playerId} playerId={reel.playerId} onAdd={(c) => setItems((xs) => [...xs, { clipId: c.id, startMs: c.startMs, endMs: c.endMs, clip: c, videoTitle: c.videoTitle ?? '', videoDurationMs: null }])} onClose={() => setAdding(false)} />
            : <div><button className="btn btn-ghost btn-sm" onClick={() => setAdding(true)}><Icon name="plus" />Add clips</button></div>)}
          {error && <div className="alert alert-error" role="alert">{error}</div>}
          {canEdit && (
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-primary" onClick={save} disabled={busy || !dirty || items.some((i) => i.endMs <= i.startMs) || !title.trim()}>Save changes</button>
              <button className="btn btn-ghost" onClick={() => setDeleting(true)} disabled={busy}><Icon name="trash" />Delete reel</button>
            </div>
          )}
        </div>
      </div>
      {deleting && <ConfirmModal title="Delete reel?" body="The reel and its exported file are deleted. Your clips stay in the library." confirmLabel="Delete reel" danger busy={busy} onConfirm={remove} onClose={() => setDeleting(false)} />}
    </div>
  );
}

/** Plays the reel's clips one after another from their source videos. */
function ReelPreview({ items, index, onIndex }: { items: Draft[]; index: number | null; onIndex: (i: number | null) => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const it = index === null ? null : items[index];
  useEffect(() => {
    const v = ref.current;
    if (!v || !it) return;
    const start = () => { v.currentTime = it.startMs / 1000; void v.play().catch(() => undefined); };
    if (v.readyState >= 1) start(); else v.addEventListener('loadedmetadata', start, { once: true });
    return () => v.removeEventListener('loadedmetadata', start);
  }, [it]);
  return (
    <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
      <div className="video-stage">
        {it
          ? <video ref={ref} src={streamUrl(it.clip.videoId)} playsInline controls aria-label="Reel preview"
              onTimeUpdate={(e) => { if (e.currentTarget.currentTime * 1000 >= it.endMs) { const n = index! + 1; if (n < items.length) onIndex(n); else { e.currentTarget.pause(); onIndex(null); } } }} />
          : <div className="empty" style={{ aspectRatio: '16 / 9', display: 'grid', placeItems: 'center', padding: 0 }}><button className="btn btn-primary" disabled={!items.length} onClick={() => onIndex(0)}><Icon name="play" />Play reel</button></div>}
      </div>
      {it && <div className="subtle" style={{ padding: '8px 12px' }}>Clip {index! + 1} of {items.length}: {it.clip.title}</div>}
    </div>
  );
}

function AddClips({ teamId, playerOnly, playerId, onAdd, onClose }: { teamId: string; playerOnly: boolean; playerId: string | null; onAdd: (c: Clip) => void; onClose: () => void }) {
  const clips = useClips(teamId, playerOnly && playerId ? `?playerId=${playerId}&verified=true` : '');
  const [query, setQuery] = useState('');
  const list = useMemo(() => (clips.data ?? []).filter((c) => c.title.toLowerCase().includes(query.toLowerCase())), [clips.data, query]);
  return (
    <div className="card card-inset" style={{ display: 'grid', gap: 8 }}>
      <div style={{ display: 'flex', gap: 8 }}>
        <input className="input" placeholder="Search clips" aria-label="Search clips" value={query} onChange={(e) => setQuery(e.target.value)} />
        <button className="btn btn-ghost btn-sm" onClick={onClose}>Done</button>
      </div>
      {playerOnly && <p className="subtle" style={{ margin: 0 }}>Player reels use confirmed clips of this player only.</p>}
      <ul className="list" style={{ maxHeight: 320, overflow: 'auto' }}>
        {list.map((c) => (
          <li key={c.id} className="list-row">
            <div style={{ flex: 1, minWidth: 0 }}><strong>{c.title}</strong><div className="subtle">{c.videoTitle} · {formatTime(c.startMs)}</div></div>
            {!c.verified && <span className="badge badge-warn">Unconfirmed</span>}
            <button className="btn btn-ghost btn-sm" onClick={() => onAdd(c)}>Add</button>
          </li>
        ))}
        {!list.length && <li className="muted">No clips.</li>}
      </ul>
    </div>
  );
}
