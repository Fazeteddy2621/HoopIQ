import { useState } from 'react';
import { Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import { NOTE_CATEGORIES, NOTE_CATEGORY_LABELS, type NoteCreate } from '@hoopiq/shared';
import { api, errorMessage } from '../lib/api.ts';
import { addNote } from '../lib/gameStore.ts';
import { db } from '../lib/db.ts';
import { useToast } from '../lib/toast.tsx';
import { Modal, ConfirmModal } from './Modal.tsx';
import { Icon } from './Icon.tsx';

type Category = NoteCreate['category'];

export interface ServerNote extends NoteCreate {
  version: number;
  createdAt: string;
  updatedAt: string;
  player: { firstName: string; lastName: string; jerseyNumber: string } | null;
  game: { opponent: string; scheduledAt: string; homeAway: string } | null;
}
/** A note as listed: from the server, or created on this device and not synced yet. */
export type ListedNote = ServerNote & { unsynced?: boolean; playerLabel?: string; gameLabel?: string };

export interface Option { id: string; label: string }

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Notes created on this device that haven't reached the server yet (so they never "disappear" offline). */
export function usePendingNotes(teamId: string | undefined): NoteCreate[] {
  return useLiveQuery(async () => {
    if (!teamId) return [];
    const ops = await db.outbox.toArray();
    return ops.flatMap((o) => (o.op.kind === 'note.create' && o.op.note.teamId === teamId ? [o.op.note] : []));
  }, [teamId], []);
}

/** Create (offline-capable, via the outbox) or edit (online, version-checked) a note. */
export function NoteModal({ teamId, note, players, games, defaults, video, onClose, onSaved }: {
  teamId: string;
  /** Timestamp note on a recording. */
  video?: { videoId: string; videoMs: number; label: string };
  note?: ServerNote;
  players: Option[];
  games: Option[];
  defaults?: { playerId?: string | null; gameId?: string | null; category?: Category };
  onClose: () => void;
  onSaved?: () => void;
}) {
  const toast = useToast();
  const qc = useQueryClient();
  const [body, setBody] = useState(note?.body ?? '');
  const [category, setCategory] = useState<Category>(note?.category ?? defaults?.category ?? 'general');
  const [playerId, setPlayerId] = useState(note?.playerId ?? defaults?.playerId ?? '');
  const [gameId, setGameId] = useState(note?.gameId ?? defaults?.gameId ?? '');
  const [noteDate, setNoteDate] = useState(note?.noteDate.slice(0, 10) ?? today());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!body.trim()) { setError('Write something first.'); return; }
    setBusy(true);
    setError('');
    try {
      if (note) {
        await api(`/notes/${note.id}`, { method: 'PATCH', body: { version: note.version, body: body.trim(), category, playerId: playerId || null, noteDate } });
        toast('Note updated');
      } else {
        await addNote({ teamId, body: body.trim(), category, playerId: playerId || null, gameId: gameId || null, noteDate, period: null, clockMs: null,
          videoId: video?.videoId ?? null, videoMs: video?.videoMs ?? null });
        toast('Note saved');
      }
      await qc.invalidateQueries({ queryKey: ['notes'] });
      onSaved?.();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <Modal title={note ? 'Edit note' : 'New note'} onClose={onClose}>
      <form onSubmit={save} style={{ display: 'grid', gap: 12 }}>
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        {video && <div className="badge badge-accent" style={{ justifySelf: 'start' }}>{video.label}</div>}
        <div className="field">
          <label htmlFor="n-body">Note</label>
          <textarea id="n-body" className="input" style={{ minHeight: 110 }} value={body} onChange={(e) => setBody(e.target.value)} maxLength={5000} />
        </div>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="n-cat">Category</label>
            <select id="n-cat" className="input" value={category} onChange={(e) => setCategory(e.target.value as Category)}>
              {NOTE_CATEGORIES.map((c) => <option key={c} value={c}>{NOTE_CATEGORY_LABELS[c]}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="n-date">Date</label>
            <input id="n-date" type="date" className="input" value={noteDate} onChange={(e) => setNoteDate(e.target.value)} required />
          </div>
          <div className="field">
            <label htmlFor="n-player">Player</label>
            <select id="n-player" className="input" value={playerId} onChange={(e) => setPlayerId(e.target.value)}>
              <option value="">Whole team</option>
              {players.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="n-game">Game</label>
            <select id="n-game" className="input" value={gameId} onChange={(e) => setGameId(e.target.value)} disabled={!!note}>
              <option value="">No game</option>
              {games.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
            </select>
            {note && <span className="hint">A note's game can't be changed.</span>}
          </div>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save note'}</button>
        </div>
      </form>
    </Modal>
  );
}

/** A list of notes with edit / delete. */
export function NoteList({ notes, canEdit, players, games, hide = [] }: {
  notes: ListedNote[]; canEdit: boolean; players: Option[]; games: Option[]; hide?: ('player' | 'game')[];
}) {
  const toast = useToast();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<ServerNote | null>(null);
  const [deleting, setDeleting] = useState<ServerNote | null>(null);
  const [busy, setBusy] = useState(false);
  if (!notes.length) return <p className="muted" style={{ margin: 0 }}>No notes found.</p>;
  return (
    <>
      <div data-testid="note-list">
        {notes.map((n) => (
          <article key={n.id} className="note">
            <div className="note-meta">
              <span>{new Date(`${n.noteDate.slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { dateStyle: 'medium' })}</span>
              <span className="badge">{NOTE_CATEGORY_LABELS[n.category]}</span>
              {!hide.includes('player') && n.playerId && (n.player || n.playerLabel) && <Link to={`/players/${n.playerId}`}>{n.playerLabel ?? `#${n.player!.jerseyNumber} ${n.player!.firstName} ${n.player!.lastName}`}</Link>}
              {!hide.includes('game') && n.gameId && (n.game || n.gameLabel) && <Link to={`/games/${n.gameId}`}>{n.gameLabel ?? `${n.game!.homeAway === 'away' ? '@' : 'vs'} ${n.game!.opponent}`}</Link>}
              {n.unsynced && <span className="badge badge-warn">Not synced</span>}
              {canEdit && !n.unsynced && (
                <span className="note-actions">
                  <button className="btn btn-ghost btn-sm icon-btn" aria-label="Edit note" onClick={() => setEditing(n)}><Icon name="edit" size={16} /></button>
                  <button className="btn btn-ghost btn-sm icon-btn" aria-label="Delete note" onClick={() => setDeleting(n)}><Icon name="trash" size={16} /></button>
                </span>
              )}
            </div>
            <div className="note-body">{n.body}</div>
          </article>
        ))}
      </div>
      {editing && <NoteModal teamId={editing.teamId} note={editing} players={players} games={games} onClose={() => setEditing(null)} />}
      {deleting && (
        <ConfirmModal title="Delete this note?" danger confirmLabel="Delete note" busy={busy} onClose={() => setDeleting(null)}
          body="The note will be permanently deleted. This can't be undone."
          onConfirm={async () => {
            setBusy(true);
            try {
              await api(`/notes/${deleting.id}`, { method: 'DELETE', body: { confirm: true } });
              await db.notes.delete(deleting.id);
              await qc.invalidateQueries({ queryKey: ['notes'] });
              toast('Note deleted');
              setDeleting(null);
            } catch (e) { toast(errorMessage(e), 'error'); }
            setBusy(false);
          }} />
      )}
    </>
  );
}

/** Turn a not-yet-synced local note into a list entry, resolving names from the given options. */
export function pendingToListed(n: NoteCreate, players: Option[], games: Option[]): ListedNote {
  return {
    ...n, version: 0, createdAt: '', updatedAt: '', unsynced: true, player: null, game: null,
    playerLabel: n.playerId ? players.find((x) => x.id === n.playerId)?.label ?? 'Player' : undefined,
    gameLabel: n.gameId ? games.find((x) => x.id === n.gameId)?.label ?? 'Game' : undefined,
  };
}
