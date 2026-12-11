import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, cachedGet } from '../lib/api.ts';
import { useTeam } from '../lib/session.tsx';
import { useToast } from '../lib/toast.tsx';
import type { Player } from '../lib/types.ts';
import { Icon } from '../components/Icon.tsx';
import { PlayerForm, type PlayerFormValues } from '../components/PlayerForm.tsx';

type Filter = 'exclude' | 'only';

export function RosterPage() {
  const { team } = useTeam();
  const qc = useQueryClient();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState<Filter>('exclude');
  const adding = params.get('add') === '1';
  const canEdit = team?.role !== 'viewer';

  const q = useQuery({
    queryKey: ['players', team?.id, filter],
    enabled: !!team,
    queryFn: () => cachedGet<{ players: Player[] }>(`/teams/${team!.id}/players?archived=${filter}`).then((r) => r.players),
  });
  const create = useMutation({
    mutationFn: (v: PlayerFormValues) => api<{ player: Player }>(`/teams/${team!.id}/players`, { body: v }),
    onSuccess: ({ player }) => {
      qc.invalidateQueries({ queryKey: ['players', team!.id] });
      toast(`Added ${player.firstName} ${player.lastName}`);
      setParams({});
    },
  });

  if (!team) return null;
  const players = q.data ?? [];

  return (
    <div className="page">
      <div className="page-head">
        <div><div className="eyebrow">{team.name}</div><h1>Roster</h1></div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <div className="segmented" role="group" aria-label="Filter players">
            <button aria-pressed={filter === 'exclude'} onClick={() => setFilter('exclude')}>Active</button>
            <button aria-pressed={filter === 'only'} onClick={() => setFilter('only')}>Archived</button>
          </div>
          {canEdit && <button className="btn btn-primary" onClick={() => setParams({ add: '1' })}><Icon name="plus" />Add player</button>}
        </div>
      </div>

      {q.isError && <div className="alert alert-error" role="alert">{(q.error as Error).message} <button className="btn btn-sm btn-ghost" onClick={() => q.refetch()}>Retry</button></div>}
      {q.isPending ? <p className="muted">Loading roster…</p> : players.length === 0 ? (
        <div className="card empty">
          <h3>{filter === 'only' ? 'No archived players' : 'No players on the roster'}</h3>
          <p style={{ margin: 0 }}>{filter === 'only' ? 'Archived players keep their stats and can be restored any time.' : 'Add players with their jersey number and position.'}</p>
          {filter === 'exclude' && canEdit && <button className="btn btn-primary" onClick={() => setParams({ add: '1' })}>Add player</button>}
        </div>
      ) : (
        <div className="player-grid">
          {players.map((p) => (
            <Link key={p.id} to={`/players/${p.id}`} className={`player-card ${p.archivedAt ? 'archived' : ''}`}>
              <div className="avatar">{p.jerseyNumber}</div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="name">{p.firstName} {p.lastName}</div>
                <div className="subtle">{[p.position, p.heightCm ? `${p.heightCm} cm` : null].filter(Boolean).join(' · ') || '—'}</div>
              </div>
              {p.archivedAt && <span className="badge">Archived</span>}
            </Link>
          ))}
        </div>
      )}

      {adding && canEdit && (
        <PlayerForm title="Add player" onClose={() => setParams({})} onSubmit={async (v) => { await create.mutateAsync(v); }} />
      )}
    </div>
  );
}
