import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api, cachedGet } from '../lib/api.ts';
import { useTeam } from '../lib/session.tsx';
import type { Player } from '../lib/types.ts';
import { Icon } from '../components/Icon.tsx';
import { useGamesList, resultOf, GameRow } from './GamesPage.tsx';
import { points, reb, NOTE_CATEGORY_LABELS } from '@hoopiq/shared';
import { useSeasonStats, nameLookup, fmt1, pct1 } from '../lib/stats.ts';
import type { ServerNote } from '../components/Notes.tsx';

export function DashboardPage() {
  const { team, season } = useTeam();
  const players = useQuery({
    queryKey: ['players', team?.id, 'exclude'],
    enabled: !!team,
    queryFn: () => cachedGet<{ players: Player[] }>(`/teams/${team!.id}/players`).then((r) => r.players),
  });
  const { games } = useGamesList(team?.id, season?.id);
  const stats = useSeasonStats(team?.id, season?.id);
  const notes = useQuery({
    queryKey: ['notes', team?.id, { recent: true }],
    enabled: !!team,
    queryFn: () => cachedGet<{ notes: ServerNote[] }>(`/teams/${team!.id}/notes?limit=3`).then((r) => r.notes),
  });
  if (!team) return null;
  const roster = players.data ?? [];
  const s = team.settings;
  const final = games.filter((g) => g.status === 'final');
  const rec = final.reduce((a, g) => { const r = resultOf(g); if (r) a[r]++; return a; }, { W: 0, L: 0, T: 0 });
  const winPct = final.length ? ((rec.W + rec.T * 0.5) / final.length) : null;
  const live = games.filter((g) => g.status === 'live');
  const upcoming = games.filter((g) => g.status === 'scheduled').reverse().slice(0, 3);
  const recent = final.slice(0, 5);
  const ppg = final.length ? final.reduce((t, g) => t + g.ourScore, 0) / final.length : null;
  const oppg = final.length ? final.reduce((t, g) => t + g.oppScore, 0) / final.length : null;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">{season?.name ?? 'No current season'}</div>
          <h1>{team.name}</h1>
        </div>
      </div>

      <div className="grid grid-stats" style={{ marginBottom: 24 }}>
        <div className="stat-tile"><div className="label">Record</div><div className="value" data-testid="record">{rec.W}–{rec.L}{rec.T ? `–${rec.T}` : ''}</div><div className="hint">{final.length} game{final.length === 1 ? '' : 's'} played</div></div>
        <div className="stat-tile"><div className="label">Win %</div><div className="value">{winPct === null ? '—' : `${(winPct * 100).toFixed(0)}%`}</div><div className="hint">{final.length ? `${final.length}-game sample` : 'No completed games'}</div></div>
        <div className="stat-tile"><div className="label">Points / game</div><div className="value">{ppg === null ? '—' : ppg.toFixed(1)}</div><div className="hint">{oppg === null ? 'No completed games' : `Allowing ${oppg.toFixed(1)}`}</div></div>
        <div className="stat-tile"><div className="label">Roster</div><div className="value">{players.isPending ? '…' : roster.length}</div><div className="hint">{s.periods}×{s.periodMinutes}′ {s.periods === 2 ? 'halves' : 'quarters'}</div></div>
      </div>

      {live.length > 0 && (
        <section className="card" style={{ marginBottom: 16 }}>
          <div className="card-head"><h2>Live now</h2></div>
          <div style={{ display: 'grid', gap: 8 }}>{live.map((g) => <GameRow key={g.id} g={g} />)}</div>
        </section>
      )}
      <div className="grid grid-2" style={{ marginBottom: 16 }}>
        <section className="card">
          <div className="card-head"><h2>Recent games</h2><Link to="/games" className="subtle">All games</Link></div>
          {recent.length === 0 ? <p className="muted" style={{ margin: 0 }}>No completed games yet.</p> : <div style={{ display: 'grid', gap: 8 }}>{recent.map((g) => <GameRow key={g.id} g={g} />)}</div>}
        </section>
        <section className="card">
          <div className="card-head"><h2>Upcoming</h2></div>
          {upcoming.length === 0 ? <p className="muted" style={{ margin: 0 }}>Nothing scheduled.</p> : <div style={{ display: 'grid', gap: 8 }}>{upcoming.map((g) => <GameRow key={g.id} g={g} />)}</div>}
        </section>
      </div>
      {stats.data && stats.data.season.games.length > 0 && (() => {
        const { season: ss, players: pl } = stats.data;
        const names = nameLookup(pl);
        const last = ss.games[ss.games.length - 1]!;
        const top = [...last.players].filter((x) => x.played).sort((a, b) => points(b.line) - points(a.line) || reb(b.line) - reb(a.line)).slice(0, 3);
        return (
          <div className="grid grid-2" style={{ marginBottom: 16 }}>
            <section className="card">
              <div className="card-head"><h2>Team averages</h2><Link to="/stats" className="subtle">Statistics</Link></div>
              <div className="kv-grid" data-testid="team-averages">
                <div><span>Rebounds</span><b>{fmt1(ss.team.perGame.reb)}</b></div>
                <div><span>Assists</span><b>{fmt1(ss.team.perGame.ast)}</b></div>
                <div><span>Turnovers</span><b>{fmt1(ss.team.perGame.tov)}</b></div>
                <div><span>Steals</span><b>{fmt1(ss.team.perGame.stl)}</b></div>
                <div><span>FG%</span><b>{pct1(ss.team.fgPct)}</b></div>
                <div><span>3P%</span><b>{pct1(ss.team.fg3Pct)}</b></div>
              </div>
              <p className="subtle" style={{ marginBottom: 0 }}>Per game over {ss.games.length} final game{ss.games.length === 1 ? '' : 's'}.</p>
            </section>
            <section className="card">
              <div className="card-head"><h2>Recent performances</h2><Link to={`/games/${last.id}`} className="subtle">{last.homeAway === 'away' ? '@' : 'vs'} {last.opponent} · {last.result} {last.ourScore}–{last.oppScore}</Link></div>
              {top.length === 0 ? <p className="muted" style={{ margin: 0 }}>No player statistics in the last game.</p> : (
                <div className="list">{top.map((x) => {
                  const n = names(x.playerId);
                  return (
                    <Link key={x.playerId} to={`/players/${x.playerId}`} className="list-row" style={{ color: 'inherit' }}>
                      <div className="avatar">{n?.jerseyNumber ?? '?'}</div>
                      <div style={{ flex: 1 }}><div style={{ fontWeight: 600 }}>{n ? `${n.firstName} ${n.lastName}` : 'Unknown player'}</div>
                        <div className="subtle">{reb(x.line)} reb · {x.line.ast} ast · {x.line.stl} stl · {x.line.tov} to</div></div>
                      <b style={{ fontSize: 20 }}>{points(x.line)}<span className="subtle"> pts</span></b>
                    </Link>
                  );
                })}</div>
              )}
            </section>
          </div>
        );
      })()}
      <div className="grid grid-2">
        <section className="card">
          <div className="card-head"><h2>Quick actions</h2></div>
          <div className="quick-actions">
            {team.role !== 'viewer' && <Link className="quick-action" to="/live"><Icon name="live" />{live.length ? 'Resume live game' : 'Start a game'}</Link>}
            <Link className="quick-action" to="/roster?add=1"><Icon name="plus" />Add a player</Link>
            <Link className="quick-action" to="/roster"><Icon name="roster" />Open roster</Link>
            <Link className="quick-action" to="/games"><Icon name="games" />Game history</Link>
            <Link className="quick-action" to="/stats"><Icon name="stats" />View statistics</Link>
            <Link className="quick-action" to="/notes"><Icon name="notes" />Notes</Link>
            {team.role !== 'viewer' && <Link className="quick-action" to="/hoopiq/upload"><Icon name="upload" />Upload video</Link>}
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
      <section className="card" style={{ marginTop: 16 }}>
        <div className="card-head"><h2>Recent notes</h2><Link to="/notes" className="subtle">All notes</Link></div>
        {!notes.data?.length ? <p className="muted" style={{ margin: 0 }}>{notes.isPending ? 'Loading…' : 'No notes yet.'}</p> : (
          <div className="list">{notes.data.map((n) => (
            <div key={n.id} className="note">
              <div className="note-meta"><span>{n.noteDate.slice(0, 10)}</span><span className="badge">{NOTE_CATEGORY_LABELS[n.category]}</span>
                {n.player && <span>#{n.player.jerseyNumber} {n.player.firstName} {n.player.lastName}</span>}</div>
              <div className="note-body">{n.body}</div>
            </div>
          ))}</div>
        )}
      </section>
    </div>
  );
}
