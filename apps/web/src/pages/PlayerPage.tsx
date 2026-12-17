import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api.ts';
import { useTeam } from '../lib/session.tsx';
import { useToast } from '../lib/toast.tsx';
import type { Player } from '../lib/types.ts';
import { Icon } from '../components/Icon.tsx';
import { PlayerForm, type PlayerFormValues } from '../components/PlayerForm.tsx';
import { ConfirmModal } from '../components/Modal.tsx';
import { PlayerSeasonSection, PlayerNotesSection } from '../components/PlayerSections.tsx';
import { PlayerFilmSection, PlayerAiReportsSection } from '../components/PlayerFilm.tsx';
import { useAiEnabled } from '../lib/ai.ts';

export function PlayerPage() {
  const { id } = useParams();
  const { team } = useTeam();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<'archive' | 'delete' | null>(null);
  const canEdit = team?.role !== 'viewer';
  const aiEnabled = useAiEnabled();

  const q = useQuery({ queryKey: ['player', id], queryFn: () => api<{ player: Player }>(`/players/${id}`).then((r) => r.player) });
  const refresh = (p: Player) => {
    qc.setQueryData(['player', id], p);
    qc.invalidateQueries({ queryKey: ['players', p.teamId] });
  };
  const update = useMutation({
    mutationFn: (v: PlayerFormValues) => api<{ player: Player }>(`/players/${id}`, { method: 'PATCH', body: v }),
    onSuccess: ({ player }) => { refresh(player); setEditing(false); toast('Player updated'); },
  });
  const action = useMutation({
    mutationFn: (kind: 'archive' | 'restore') => api<{ player: Player }>(`/players/${id}/${kind}`, { method: 'POST' }),
    onSuccess: ({ player }, kind) => { refresh(player); setConfirm(null); toast(kind === 'archive' ? 'Player archived' : 'Player restored'); },
    onError: (e) => { setConfirm(null); toast(errorMessage(e), 'error'); },
  });
  const remove = useMutation({
    mutationFn: () => api(`/players/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['players'] });
      toast('Player deleted');
      navigate('/roster');
    },
    onError: (e) => { setConfirm(null); toast(errorMessage(e), 'error'); },
  });

  if (q.isPending) return <div className="page"><p className="muted">Loading…</p></div>;
  if (q.isError) return <div className="page"><div className="alert alert-error">{(q.error as Error).message}</div><p><Link to="/roster">Back to roster</Link></p></div>;
  const p = q.data;

  return (
    <div className="page">
      <Link to="/roster" className="subtle" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginBottom: 16 }}><Icon name="back" size={16} />Roster</Link>
      <div className="card" style={{ display: 'flex', gap: 20, alignItems: 'center', flexWrap: 'wrap', marginBottom: 16 }}>
        <div className="avatar avatar-lg">{p.jerseyNumber}</div>
        <div style={{ flex: 1, minWidth: 200 }}>
          <h1>{p.firstName} {p.lastName}</h1>
          <div className="muted" style={{ marginTop: 4 }}>
            #{p.jerseyNumber}{p.position ? ` · ${p.position}` : ''}{p.heightCm ? ` · ${p.heightCm} cm` : ''}
          </div>
          <div style={{ marginTop: 8 }}>{p.archivedAt ? <span className="badge">Archived</span> : <span className="badge badge-accent">Active</span>}</div>
        </div>
        {canEdit && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn btn-ghost" onClick={() => setEditing(true)}><Icon name="edit" />Edit</button>
            {p.archivedAt
              ? <button className="btn btn-ghost" onClick={() => action.mutate('restore')} disabled={action.isPending}><Icon name="restore" />Restore</button>
              : <button className="btn btn-ghost" onClick={() => setConfirm('archive')}><Icon name="archive" />Archive</button>}
            <button className="btn btn-danger icon-btn" onClick={() => setConfirm('delete')} aria-label="Delete player"><Icon name="trash" /></button>
          </div>
        )}
      </div>

      <PlayerSeasonSection player={p} />
      <div style={{ marginTop: 16 }}><PlayerFilmSection player={p} /></div>
      {aiEnabled && <div style={{ marginTop: 16 }}><PlayerAiReportsSection player={p} canEdit={canEdit} /></div>}
      <div className="grid grid-2" style={{ marginTop: 16 }}>
        <PlayerNotesSection player={p} canEdit={canEdit} />
        <section className="card">
          <div className="card-head"><h2>Profile notes</h2></div>
          {p.notes ? <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{p.notes}</p> : <p className="muted" style={{ margin: 0 }}>None. Add background (strengths, role, medical info) with Edit.</p>}
        </section>
      </div>

      {editing && <PlayerForm title="Edit player" initial={p} onClose={() => setEditing(false)} onSubmit={async (v) => { await update.mutateAsync(v); }} />}
      {confirm === 'archive' && (
        <ConfirmModal title="Archive player?" confirmLabel="Archive" busy={action.isPending}
          body={<>{p.firstName} will be hidden from the active roster and new games. All past statistics are kept, and you can restore them at any time.</>}
          onConfirm={() => action.mutate('archive')} onClose={() => setConfirm(null)} />
      )}
      {confirm === 'delete' && (
        <ConfirmModal title="Delete player permanently?" confirmLabel="Delete" danger busy={remove.isPending}
          body={<>This can't be undone. Players who have appeared in games can't be deleted. Archive them instead so past box scores stay accurate.</>}
          onConfirm={() => remove.mutate()} onClose={() => setConfirm(null)} />
      )}
    </div>
  );
}
