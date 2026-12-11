import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api.ts';
import { useTeam } from '../lib/session.tsx';
import type { Player } from '../lib/types.ts';
import { Icon } from '../components/Icon.tsx';

export function DashboardPage() {
  const { team, season } = useTeam();
  const players = useQuery({
    queryKey: ['players', team?.id, 'exclude'],
    enabled: !!team,
    queryFn: () => api<{ players: Player[] }>(`/teams/${team!.id}/players`).then((r) => r.players),
  });
  if (!team) return null;
  const roster = players.data ?? [];
  const s = team.settings;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">{season?.name ?? 'No current season'}</div>
          <h1>{team.name}</h1>
        </div>
      </div>

      <div className="grid grid-stats" style={{ marginBottom: 24 }}>
        <div className="stat-tile"><div className="label">Roster</div><div className="value">{players.isPending ? '…' : roster.length}</div><div className="hint">active players</div></div>
        <div className="stat-tile"><div className="label">Games played</div><div className="value">0</div><div className="hint">Game tracking arrives in Phase 2</div></div>
        <div className="stat-tile"><div className="label">Format</div><div className="value">{s.periods}×{s.periodMinutes}′</div><div className="hint">{s.periods === 2 ? 'halves' : 'quarters'}, {s.overtimeMinutes}′ OT</div></div>
      </div>

      <div className="grid grid-2">
        <section className="card">
          <div className="card-head"><h2>Quick actions</h2></div>
          <div className="quick-actions">
            <Link className="quick-action" to="/roster?add=1"><Icon name="plus" />Add a player</Link>
            <Link className="quick-action" to="/roster"><Icon name="roster" />Open roster</Link>
            <Link className="quick-action" to="/settings"><Icon name="settings" />Team settings</Link>
          </div>
        </section>
        <section className="card">
          <div className="card-head"><h2>Roster</h2><Link to="/roster" className="subtle">View all</Link></div>
          {roster.length === 0 ? (
            <div className="empty" style={{ padding: 24 }}>
              <h3>No players yet</h3>
              <p style={{ margin: 0 }}>Add your roster to start tracking games.</p>
              <Link className="btn btn-primary" to="/roster?add=1">Add a player</Link>
            </div>
          ) : (
            <div className="list">
              {roster.slice(0, 6).map((p) => (
                <Link key={p.id} to={`/players/${p.id}`} className="list-row" style={{ color: 'inherit' }}>
                  <div className="avatar">{p.jerseyNumber}</div>
                  <div style={{ flex: 1 }}><div style={{ fontWeight: 600 }}>{p.firstName} {p.lastName}</div><div className="subtle">{p.position ?? '—'}</div></div>
                  <Icon name="chevron" size={18} />
                </Link>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
