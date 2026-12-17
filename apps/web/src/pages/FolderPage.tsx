import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api.ts';
import { useTeam } from '../lib/session.tsx';
import { useToast } from '../lib/toast.tsx';
import { formatTime } from '../lib/videos.ts';
import { useClips } from '../lib/ai.ts';
import { useFolder } from '../lib/folders.ts';
import { ConfirmModal, Modal } from '../components/Modal.tsx';
import { ShareModal, SharedLinks } from '../components/ClipShare.tsx';
import { Icon } from '../components/Icon.tsx';

const clipLink = (c: { videoId: string; startMs: number }) => `/hoopiq/videos/${c.videoId}?t=${c.startMs}`;

export function FolderPage() {
  const { id } = useParams();
  const { team } = useTeam();
  const folder = useFolder(id);
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const canEdit = team?.role !== 'viewer';
  const [renaming, setRenaming] = useState<string | null>(null);
  const [modal, setModal] = useState<'add' | 'share' | 'delete' | null>(null);
  const [busy, setBusy] = useState(false);

  if (folder.isPending) return <div className="page"><p className="muted">Loading…</p></div>;
  if (folder.error || !folder.data) {
    return <div className="page empty"><h3>{errorMessage(folder.error)}</h3><Link to="/hoopiq/highlights">Back to Highlights</Link></div>;
  }
  const f = folder.data;
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['folder', f.id] });
    await qc.invalidateQueries({ queryKey: ['folders'] });
  };
  async function act(fn: () => Promise<unknown>, msg?: string) {
    setBusy(true);
    try { await fn(); await refresh(); if (msg) toast(msg); }
    catch (e) { toast(errorMessage(e), 'error'); }
    setBusy(false);
  }
  const move = (i: number, d: -1 | 1) => {
    const ids = f.clips.map((c) => c.id);
    [ids[i], ids[i + d]] = [ids[i + d]!, ids[i]!];
    return act(() => api(`/folders/${f.id}/order`, { method: 'PUT', body: { clipIds: ids } }));
  };
  const total = f.clips.reduce((n, c) => n + c.endMs - c.startMs, 0);

  return (
    <div className="page" style={{ maxWidth: 900 }}>
      <div className="page-head">
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="eyebrow"><Link to="/hoopiq/highlights">Highlights</Link> · Folder</div>
          {renaming === null
            ? <h1 style={{ overflowWrap: 'anywhere' }}>{f.name}</h1>
            : (
              <form style={{ display: 'flex', gap: 8 }} onSubmit={(e) => { e.preventDefault(); void act(() => api(`/folders/${f.id}`, { method: 'PATCH', body: { name: renaming } }), 'Folder renamed').then(() => setRenaming(null)); }}>
                <input className="input" aria-label="Folder name" autoFocus maxLength={80} value={renaming} onChange={(e) => setRenaming(e.target.value)} />
                <button className="btn btn-primary" disabled={busy || !renaming.trim()}>Save</button>
                <button type="button" className="btn btn-ghost" onClick={() => setRenaming(null)}>Cancel</button>
              </form>
            )}
          <div className="subtle">{f.clips.length} clip{f.clips.length === 1 ? '' : 's'} · {formatTime(total)}</div>
        </div>
        {canEdit && renaming === null && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn btn-ghost btn-sm" onClick={() => setRenaming(f.name)}><Icon name="edit" /> Rename</button>
            <button className="btn btn-primary btn-sm" disabled={!f.clips.length} onClick={() => setModal('share')}><Icon name="share" /> Share folder</button>
            <button className="btn btn-ghost btn-sm" onClick={() => setModal('delete')}><Icon name="trash" /> Delete</button>
          </div>
        )}
      </div>

      <section aria-labelledby="folder-clips-h">
        <div className="card-head">
          <h2 id="folder-clips-h">Clips</h2>
          {canEdit && <button className="btn btn-ghost btn-sm" onClick={() => setModal('add')}><Icon name="plus" /> Add clips</button>}
        </div>
        {!f.clips.length && <p className="muted">This folder is empty. Add clips here, or use the folder button on any clip.</p>}
        <ol className="list" data-testid="folder-clips">
          {f.clips.map((c, i) => (
            <li key={c.id} className="list-row">
              <span className="num subtle" style={{ width: 24 }}>{i + 1}</span>
              <Link to={clipLink(c)} style={{ flex: 1, minWidth: 0 }}>
                <strong>{c.title}</strong>
                <div className="subtle">{c.videoTitle}{c.opponent ? ` · vs ${c.opponent}` : ''} · {formatTime(c.endMs - c.startMs)}</div>
              </Link>
              {canEdit && (
                <>
                  <button className="btn btn-ghost btn-sm icon-btn" disabled={busy || i === 0} onClick={() => move(i, -1)} aria-label={`Move ${c.title} up`}><Icon name="up" /></button>
                  <button className="btn btn-ghost btn-sm icon-btn" disabled={busy || i === f.clips.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${c.title} down`}><Icon name="down" /></button>
                  <button className="btn btn-ghost btn-sm icon-btn" disabled={busy} onClick={() => act(() => api(`/folders/${f.id}/clips/${c.id}`, { method: 'DELETE' }), 'Removed from folder')} aria-label={`Remove ${c.title} from folder`}><Icon name="close" /></button>
                </>
              )}
            </li>
          ))}
        </ol>
      </section>

      {canEdit && team && <SharedLinks teamId={team.id} folderId={f.id} />}

      {modal === 'add' && team && <AddClipsModal teamId={team.id} have={new Set(f.clips.map((c) => c.id))} onClose={() => setModal(null)}
        onAdd={(ids) => act(() => api(`/folders/${f.id}/clips`, { body: { clipIds: ids } }), `Added ${ids.length} clip${ids.length === 1 ? '' : 's'}`).then(() => setModal(null))} busy={busy} />}
      {modal === 'share' && team && <ShareModal teamId={team.id} target={{ kind: 'folder', folderId: f.id, title: f.name }} onClose={() => setModal(null)} />}
      {modal === 'delete' && (
        <ConfirmModal title="Delete folder?" body={`“${f.name}” is deleted. The clips in it are kept, and links already made from it keep working until they expire or you turn them off.`}
          confirmLabel="Delete folder" danger busy={busy}
          onConfirm={() => act(() => api(`/folders/${f.id}`, { method: 'DELETE' }), 'Folder deleted').then(() => navigate('/hoopiq/highlights'))}
          onClose={() => setModal(null)} />
      )}
    </div>
  );
}

function AddClipsModal({ teamId, have, onAdd, onClose, busy }: { teamId: string; have: Set<string>; onAdd: (ids: string[]) => void; onClose: () => void; busy: boolean }) {
  const clips = useClips(teamId);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const list = (clips.data ?? []).filter((c) => !have.has(c.id));
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <Modal title="Add clips" onClose={onClose}>
      {clips.error && <div className="alert alert-error" role="alert">{errorMessage(clips.error)}</div>}
      {clips.data && !list.length && <p className="muted">Every clip is already in this folder. Make more clips on a video’s Clips tab.</p>}
      <ul className="list" style={{ maxHeight: '50vh', overflow: 'auto' }} data-testid="add-clip-choices">
        {list.map((c) => (
          <li key={c.id}>
            <label className="list-row check" style={{ cursor: 'pointer' }}>
              <input type="checkbox" checked={picked.has(c.id)} onChange={() => toggle(c.id)} />
              <span style={{ flex: 1, minWidth: 0 }}><strong>{c.title}</strong><span className="subtle"> · {c.videoTitle} · {formatTime(c.endMs - c.startMs)}</span></span>
            </label>
          </li>
        ))}
      </ul>
      <div className="modal-actions">
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || !picked.size} onClick={() => onAdd(list.filter((c) => picked.has(c.id)).map((c) => c.id))}>Add {picked.size || ''}</button>
      </div>
    </Modal>
  );
}
