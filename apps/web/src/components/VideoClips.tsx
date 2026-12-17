import { useState } from 'react';
import { Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api.ts';
import { useToast } from '../lib/toast.tsx';
import { formatTime, type Video } from '../lib/videos.ts';
import { useClips, type Clip } from '../lib/ai.ts';
import { usePlayerOptions } from '../pages/NotesPage.tsx';
import { ConfirmModal } from './Modal.tsx';
import { Icon } from './Icon.tsx';
import { ClipActions } from './ClipShare.tsx';

const CATEGORIES: { key: Clip['category']; label: string }[] = [
  { key: 'offense', label: 'Offense' }, { key: 'defense', label: 'Defense' }, { key: 'hustle', label: 'Hustle' }, { key: 'other', label: 'Other' },
];

/** Hand-made highlight clips for one video. A clip a coach makes is always "confirmed". No AI involved. */
export function ClipsPanel({ video, now, onPlayFrom, canEdit }: { video: Video; now: number; onPlayFrom: (ms: number) => void; canEdit: boolean }) {
  const clips = useClips(video.teamId, `?videoId=${video.id}`);
  const players = usePlayerOptions(video.teamId);
  const name = new Map(players.map((p) => [p.id, p.label]));
  const qc = useQueryClient();
  const toast = useToast();
  const [deleting, setDeleting] = useState<Clip | null>(null);
  const [busy, setBusy] = useState(false);
  const list = [...(clips.data ?? [])].sort((a, b) => a.startMs - b.startMs);

  async function remove(c: Clip) {
    setBusy(true);
    try {
      await api(`/clips/${c.id}`, { method: 'DELETE' });
      await qc.invalidateQueries({ queryKey: ['clips'] });
      await qc.invalidateQueries({ queryKey: ['reels'] });
      await qc.invalidateQueries({ queryKey: ['reel'] });
      toast('Clip deleted');
    } catch (e) { toast(errorMessage(e), 'error'); }
    setBusy(false);
    setDeleting(null);
  }

  return (
    <div style={{ display: 'grid', gap: 14 }} data-testid="clips-panel">
      {canEdit && <ClipMaker video={video} now={now} players={players} />}
      <section aria-labelledby="video-clips-h">
        <div className="card-head"><h3 id="video-clips-h" style={{ margin: 0 }}>Clips from this video</h3><Link to="/hoopiq/highlights">Highlights</Link></div>
        {clips.error && <div className="alert alert-error" role="alert">{errorMessage(clips.error)}</div>}
        {clips.data && !list.length && <p className="muted" style={{ margin: 0 }}>No clips yet. Pause on a great play and make one.</p>}
        <ol className="ai-list" data-testid="video-clips">
          {list.map((c) => (
            <li key={c.id} className="ai-row">
              <div className="ai-row-main">
                <button className="time-btn num" onClick={() => onPlayFrom(c.startMs)} aria-label={`Play clip ${c.title}`}>{formatTime(c.startMs)}</button>
                <strong style={{ flex: 1, minWidth: 0 }}>{c.title}</strong>
                <span className="subtle num">{formatTime(c.endMs - c.startMs)}</span>
                {canEdit && <ClipActions teamId={video.teamId} clip={c} />}
                {canEdit && !c.aiEventId && (
                  <button className="btn btn-ghost btn-sm icon-btn" onClick={() => setDeleting(c)} aria-label={`Delete clip ${c.title}`}><Icon name="trash" /></button>
                )}
              </div>
              <div className="subtle">{CATEGORIES.find((x) => x.key === c.category)?.label}{c.playerId ? ` · ${name.get(c.playerId) ?? 'Player'}` : ' · Team'}</div>
            </li>
          ))}
        </ol>
      </section>
      {deleting && (
        <ConfirmModal title="Delete clip?" body={`“${deleting.title}” is deleted and removed from any reel that uses it. The video is not changed.`}
          confirmLabel="Delete clip" danger busy={busy} onConfirm={() => remove(deleting)} onClose={() => setDeleting(null)} />
      )}
    </div>
  );
}

/** Mark a highlight around the current moment of the video. */
function ClipMaker({ video, now, players }: { video: Video; now: number; players: { id: string; label: string }[] }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [before, setBefore] = useState(6);
  const [after, setAfter] = useState(3);
  const [category, setCategory] = useState<Clip['category']>('offense');
  const [playerId, setPlayerId] = useState('');
  const [busy, setBusy] = useState(false);
  const dur = video.durationMs ?? 0;
  const startMs = Math.max(0, now - before * 1000);
  const endMs = Math.min(dur, now + after * 1000);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/videos/${video.id}/clips`, { body: { startMs, endMs, eventMs: Math.min(Math.max(now, startMs), endMs), title, category, playerId: playerId || null } });
      await qc.invalidateQueries({ queryKey: ['clips'] });
      toast('Clip saved to Highlights');
      setTitle('');
    } catch (err) { toast(errorMessage(err), 'error'); }
    setBusy(false);
  }
  return (
    <form onSubmit={save} className="card card-inset" style={{ display: 'grid', gap: 8 }} aria-labelledby="make-clip-h">
      <h3 id="make-clip-h" style={{ margin: 0 }}>Make a clip at {formatTime(now)}</h3>
      <p className="subtle" style={{ margin: 0 }}>Pause the video on the play, then save the seconds around it.</p>
      <label className="field"><span>Clip title</span><input className="input" required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Corner three" /></label>
      <div style={{ display: 'flex', gap: 8 }}>
        <label className="field" style={{ flex: 1 }}><span>Seconds before</span><input className="input num" type="number" min={0} max={60} value={before} onChange={(e) => setBefore(Number(e.target.value))} /></label>
        <label className="field" style={{ flex: 1 }}><span>Seconds after</span><input className="input num" type="number" min={0} max={60} value={after} onChange={(e) => setAfter(Number(e.target.value))} /></label>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <label className="field" style={{ flex: '1 1 140px' }}><span>Category</span>
          <select className="input" value={category} onChange={(e) => setCategory(e.target.value as Clip['category'])}>
            {CATEGORIES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
          </select>
        </label>
        <label className="field" style={{ flex: '1 1 180px' }}><span>Player</span>
          <select className="input" value={playerId} onChange={(e) => setPlayerId(e.target.value)}>
            <option value="">Team clip</option>
            {players.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </label>
      </div>
      <div className="subtle num">{formatTime(startMs)}–{formatTime(endMs)} ({formatTime(Math.max(0, endMs - startMs))})</div>
      <div><button className="btn btn-primary btn-sm" disabled={busy || endMs <= startMs || !title.trim()}>Save clip</button></div>
    </form>
  );
}
