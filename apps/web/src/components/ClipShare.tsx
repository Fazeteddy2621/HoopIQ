import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api.ts';
import { useToast } from '../lib/toast.tsx';
import { formatTime } from '../lib/videos.ts';
import { useFolders, useShares, SHARE_EXPIRY, shareUrl, expiryText, type ShareLink } from '../lib/folders.ts';
import { Modal, ConfirmModal } from './Modal.tsx';
import { ProgressBar } from './VideoBits.tsx';
import { Icon } from './Icon.tsx';

/** Put one or more clips in a folder, or in a new folder named here. */
export function AddToFolderModal({ teamId, clipIds, label, onClose }: { teamId: string; clipIds: string[]; label: string; onClose: () => void }) {
  const folders = useFolders(teamId);
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const done = async (msg: string) => {
    await qc.invalidateQueries({ queryKey: ['folders'] });
    await qc.invalidateQueries({ queryKey: ['folder'] });
    toast(msg);
    onClose();
  };
  async function addTo(id: string, folderName: string) {
    setBusy(true);
    setError('');
    try {
      const r = await api<{ added: number }>(`/folders/${id}/clips`, { body: { clipIds } });
      await done(r.added ? `Added to “${folderName}”` : `Already in “${folderName}”`);
    } catch (e) { setError(errorMessage(e)); setBusy(false); }
  }
  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api(`/teams/${teamId}/folders`, { body: { name, clipIds } });
      await done(`Folder “${name.trim()}” created`);
    } catch (err) { setError(errorMessage(err)); setBusy(false); }
  }
  return (
    <Modal title="Add to folder" onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>{label}</p>
      <form onSubmit={create} style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
        <label className="field" style={{ flex: 1 }}><span>New folder</span>
          <input className="input" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Press break, For parents" />
        </label>
        <button className="btn btn-primary" disabled={busy || !name.trim()}>Create</button>
      </form>
      {folders.error && <div className="alert alert-error" role="alert">{errorMessage(folders.error)}</div>}
      {!!folders.data?.length && (
        <>
          <div className="subtle" style={{ margin: '14px 0 4px' }}>Or add to an existing folder</div>
          <ul className="list" data-testid="folder-choices">
            {folders.data.map((f) => (
              <li key={f.id} className="list-row">
                <Icon name="folder" />
                <span style={{ flex: 1, minWidth: 0 }}><strong>{f.name}</strong> <span className="subtle">· {f.clipCount ?? 0} clip{f.clipCount === 1 ? '' : 's'}</span></span>
                <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => addTo(f.id, f.name)} aria-label={`Add to ${f.name}`}>Add</button>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && <div className="alert alert-error" role="alert">{error}</div>}
    </Modal>
  );
}

/**
 * Make a link that plays just these clips, for people without an account (players, families, recruiters).
 * The server renders a separate video from the clip ranges; the full game recording is never shared.
 */
export function ShareModal({ teamId, target, onClose }: {
  teamId: string; target: { kind: 'clip'; clipId: string; title: string } | { kind: 'folder'; folderId: string; title: string }; onClose: () => void;
}) {
  const qc = useQueryClient();
  const [days, setDays] = useState<1 | 7 | 30>(7);
  const [share, setShare] = useState<ShareLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Follow the render until the video is ready.
  useEffect(() => {
    if (!share || share.status === 'ready' || share.status === 'failed') return;
    const t = setTimeout(async () => {
      try { setShare((await api<{ share: ShareLink }>(`/shares/${share.id}`)).share); }
      catch (e) { setError(errorMessage(e)); }
    }, 1000);
    return () => clearTimeout(t);
  }, [share]);
  useEffect(() => { if (share?.status === 'ready') void qc.invalidateQueries({ queryKey: ['shares'] }); }, [share?.status, qc]);

  async function create() {
    setBusy(true);
    setError('');
    try {
      const body = target.kind === 'clip' ? { kind: 'clip', clipId: target.clipId, expiresInDays: days } : { kind: 'folder', folderId: target.folderId, expiresInDays: days };
      const r = await api<{ share: ShareLink }>(`/teams/${teamId}/shares`, { body });
      setShare(r.share);
      await qc.invalidateQueries({ queryKey: ['shares'] });
    } catch (e) { setError(errorMessage(e)); }
    setBusy(false);
  }

  return (
    <Modal title={target.kind === 'clip' ? 'Share clip' : 'Share folder'} onClose={onClose}>
      <p style={{ marginTop: 0 }}><strong>{target.title}</strong></p>
      {!share && (
        <div style={{ display: 'grid', gap: 12 }}>
          <div className="alert alert-info" role="note">
            Anyone with the link can watch {target.kind === 'clip' ? 'this clip' : 'the clips in this folder'} without signing in, and download it.
            Game film can show minors: share only with people you trust, and turn the link off when it is no longer needed.
            Only the clips are shared — never the full game video.
          </div>
          <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="subtle" style={{ marginBottom: 6 }}>Link works for</legend>
            <div className="chip-row" role="radiogroup" aria-label="Link works for">
              {SHARE_EXPIRY.map((x) => (
                <button key={x.days} type="button" className="chip" role="radio" aria-checked={days === x.days} aria-pressed={days === x.days} onClick={() => setDays(x.days)}>{x.label}</button>
              ))}
            </div>
          </fieldset>
          {target.kind === 'folder' && <p className="subtle" style={{ margin: 0 }}>The link shows the folder as it is now. Clips added later are not included — make a new link for those.</p>}
          {error && <div className="alert alert-error" role="alert">{error}</div>}
          <div className="modal-actions">
            <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
            <button className="btn btn-primary" onClick={create} disabled={busy}>Create link</button>
          </div>
        </div>
      )}
      {share && <ShareResult share={share} />}
      {share && error && <div className="alert alert-error" role="alert">{error}</div>}
    </Modal>
  );
}

function ShareResult({ share }: { share: ShareLink }) {
  if (share.status === 'failed') return <div className="alert alert-error" role="alert">The video could not be prepared: {share.error ?? 'unknown error'}</div>;
  if (share.status !== 'ready') {
    return (
      <div style={{ display: 'grid', gap: 8 }} data-testid="share-preparing">
        <div className="muted">Preparing the video…</div>
        <ProgressBar value={share.progress} label="Preparing shared video" />
        <p className="subtle" style={{ margin: 0 }}>You can close this; the link appears under Shared links when it is ready.</p>
      </div>
    );
  }
  return <CopyLink share={share} />;
}

/** The ready link with copy / share / open actions. */
export function CopyLink({ share }: { share: ShareLink }) {
  const toast = useToast();
  const url = shareUrl(share);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      toast('Link copied');
    } catch {
      toast('Could not copy automatically. Select the link and copy it.', 'error');
    }
  }
  async function shareNative() {
    try { await navigator.share({ title: share.title, url }); }
    catch (e) { if ((e as Error).name !== 'AbortError') toast(errorMessage(e), 'error'); }
  }
  return (
    <div style={{ display: 'grid', gap: 8 }} data-testid="share-ready">
      <label className="field"><span>Link · {expiryText(share.expiresAt)}</span>
        <input className="input" readOnly value={url} onFocus={(e) => e.currentTarget.select()} data-testid="share-url" />
      </label>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button className="btn btn-primary btn-sm" onClick={copy}><Icon name="link" /> Copy link</button>
        {typeof navigator.share === 'function' && <button className="btn btn-ghost btn-sm" onClick={shareNative}><Icon name="share" /> Share…</button>}
        <a className="btn btn-ghost btn-sm" href={url} target="_blank" rel="noreferrer">Open</a>
      </div>
    </div>
  );
}

/** The team's share links (coaches), optionally only those of one folder. Revoking stops a link at once. */
export function SharedLinks({ teamId, folderId }: { teamId: string; folderId?: string }) {
  const shares = useShares(teamId);
  const qc = useQueryClient();
  const toast = useToast();
  const [revoking, setRevoking] = useState<ShareLink | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const list = (shares.data ?? []).filter((s) => s.active && (!folderId || s.folderId === folderId));
  async function revoke(s: ShareLink) {
    setBusy(true);
    try {
      await api(`/shares/${s.id}`, { method: 'DELETE' });
      await qc.invalidateQueries({ queryKey: ['shares'] });
      toast('Link turned off');
    } catch (e) { toast(errorMessage(e), 'error'); }
    setBusy(false);
    setRevoking(null);
  }
  return (
    <section aria-labelledby={`links-h-${folderId ?? 'all'}`} style={{ marginTop: 24 }}>
      <div className="card-head"><h2 id={`links-h-${folderId ?? 'all'}`}>Shared links</h2></div>
      {shares.error && <div className="alert alert-error" role="alert">{errorMessage(shares.error)}</div>}
      {shares.data && !list.length && <p className="muted">No active links. Use Share on a clip or folder to make one.</p>}
      <ul className="list" data-testid="shared-links">
        {list.map((s) => (
          <li key={s.id} style={{ borderBottom: '1px solid var(--border)' }}>
            <div className="list-row" style={{ borderBottom: 0 }}>
              <Icon name={s.kind === 'folder' ? 'folder' : 'play'} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <strong>{s.title}</strong>
                <div className="subtle">{s.items.length} clip{s.items.length === 1 ? '' : 's'} · {formatTime(s.durationMs)} · {expiryText(s.expiresAt)}</div>
              </div>
              {(s.status === 'queued' || s.status === 'rendering') && <span className="badge">Preparing {Math.round(s.progress * 100)}%</span>}
              {s.status === 'failed' && <span className="badge badge-warn" title={s.error ?? ''}>Failed</span>}
              {s.status === 'ready' && <button className="btn btn-ghost btn-sm" onClick={() => setOpen(open === s.id ? null : s.id)} aria-expanded={open === s.id}>Link</button>}
              <button className="btn btn-ghost btn-sm" onClick={() => setRevoking(s)} aria-label={`Turn off link ${s.title}`}>Turn off</button>
            </div>
            {open === s.id && <div style={{ paddingBottom: 12 }}><CopyLink share={s} /></div>}
          </li>
        ))}
      </ul>
      {revoking && (
        <ConfirmModal title="Turn off link?" body={`The link for “${revoking.title}” stops working right away and its shared video is deleted. Your clips are not changed.`}
          confirmLabel="Turn off link" danger busy={busy} onConfirm={() => revoke(revoking)} onClose={() => setRevoking(null)} />
      )}
    </section>
  );
}

/** Folder list for the Highlights page. */
export function FoldersSection({ teamId, canEdit }: { teamId: string; canEdit: boolean }) {
  const folders = useFolders(teamId);
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/teams/${teamId}/folders`, { body: { name } });
      await qc.invalidateQueries({ queryKey: ['folders'] });
      toast(`Folder “${name.trim()}” created`);
      setName('');
    } catch (err) { toast(errorMessage(err), 'error'); }
    setBusy(false);
  }
  return (
    <section style={{ marginTop: 24 }} aria-labelledby="folders-h">
      <div className="card-head"><h2 id="folders-h">Folders</h2></div>
      {canEdit && (
        <form onSubmit={create} style={{ display: 'flex', gap: 8, alignItems: 'flex-end', marginBottom: 8 }}>
          <label className="field" style={{ flex: 1, maxWidth: 360 }}><span>New folder</span>
            <input className="input" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Name it, e.g. Defense vs Hawks" />
          </label>
          <button className="btn btn-primary" disabled={busy || !name.trim()}><Icon name="plus" /> Create folder</button>
        </form>
      )}
      {folders.error && <div className="alert alert-error" role="alert">{errorMessage(folders.error)}</div>}
      {folders.data?.length === 0 && <p className="muted">No folders yet. Group clips into folders to keep them together and share them as one video.</p>}
      <ul className="list" data-testid="folders">
        {folders.data?.map((f) => (
          <li key={f.id}>
            <Link to={`/hoopiq/folders/${f.id}`} className="list-row">
              <Icon name="folder" />
              <div style={{ flex: 1, minWidth: 0 }}>
                <strong>{f.name}</strong>
                <div className="subtle">{f.clipCount ?? 0} clip{f.clipCount === 1 ? '' : 's'} · {formatTime(f.durationMs ?? 0)}</div>
              </div>
              <Icon name="chevron" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Folder + share buttons for one clip row. */
export function ClipActions({ teamId, clip }: { teamId: string; clip: { id: string; title: string } }) {
  const [modal, setModal] = useState<'folder' | 'share' | null>(null);
  return (
    <>
      <button className="btn btn-ghost btn-sm icon-btn" onClick={() => setModal('folder')} aria-label={`Add ${clip.title} to a folder`} title="Add to folder"><Icon name="folder" /></button>
      <button className="btn btn-ghost btn-sm icon-btn" onClick={() => setModal('share')} aria-label={`Share ${clip.title}`} title="Share"><Icon name="share" /></button>
      {modal === 'folder' && <AddToFolderModal teamId={teamId} clipIds={[clip.id]} label={`“${clip.title}”`} onClose={() => setModal(null)} />}
      {modal === 'share' && <ShareModal teamId={teamId} target={{ kind: 'clip', clipId: clip.id, title: clip.title }} onClose={() => setModal(null)} />}
    </>
  );
}
