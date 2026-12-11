import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import { computeBoxScore } from '@hoopiq/shared';
import { cachedGet } from '../lib/api.ts';
import { db } from '../lib/db.ts';
import { useTeam } from '../lib/session.tsx';
import { Icon } from '../components/Icon.tsx';

export interface GameSummary {
  id: string; opponent: string; scheduledAt: string; location: string | null; homeAway: string;
  status: 'scheduled' | 'live' | 'final'; seasonId: string; ourScore: number; oppScore: number; unsynced?: boolean;
}

/** Server list merged with games that exist only on this device (created offline, not yet synced). */
export function useGamesList(teamId: string | undefined, seasonId: string | undefined) {
  const server = useQuery({
    queryKey: ['games', teamId, seasonId], enabled: !!teamId,
    queryFn: () => cachedGet<{ games: GameSummary[] }>(`/teams/${teamId}/games${seasonId ? `?seasonId=${seasonId}` : ''}`).then((r) => r.games),
  });
  const local = useLiveQuery(async () => {
    if (!teamId) return [];
    const pendingGameIds = new Set((await db.outbox.toArray()).map((o) => o.gameId));
    const games = await db.games.where('teamId').equals(teamId).toArray();
    const out: GameSummary[] = [];
    for (const g of games) {
      if (seasonId && g.seasonId !== seasonId) continue;
      if (!pendingGameIds.has(g.id)) continue;
      const box = computeBoxScore(await db.events.where('gameId').equals(g.id).toArray());
      out.push({ id: g.id, opponent: g.opponent, scheduledAt: g.scheduledAt, location: g.location, homeAway: g.homeAway, status: g.status, seasonId: g.seasonId, ourScore: box.ourScore, oppScore: box.oppScore, unsynced: true });
    }
    return out;
  }, [teamId, seasonId], []);
  const byId = new Map((server.data ?? []).map((g) => [g.id, g]));
  for (const g of local) byId.set(g.id, g); // local pending state is newer than the server's copy
  const games = [...byId.values()].sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt));
  return { games, isPending: server.isPending && !local.length, error: server.error };
}

export function resultOf(g: Pick<GameSummary, 'status' | 'ourScore' | 'oppScore'>) {
  if (g.status !== 'final') return null;
  return g.ourScore > g.oppScore ? 'W' : g.ourScore < g.oppScore ? 'L' : 'T';
}

export function GameRow({ g }: { g: GameSummary }) {
  const r = resultOf(g);
  const href = g.status === 'final' ? `/games/${g.id}` : `/games/${g.id}/live`;
  return (
    <Link to={href} className="game-row">
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 600 }}>{g.homeAway === 'away' ? '@ ' : 'vs '}{g.opponent}</div>
        <div className="subtle">{new Date(g.scheduledAt).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}{g.location ? ` · ${g.location}` : ''}</div>
      </div>
      {g.unsynced && <span className="badge badge-warn">Not synced</span>}
      {g.status === 'live' && <span className="badge badge-live">LIVE</span>}
      {g.status === 'scheduled' && <span className="badge">Not started</span>}
      {r && <span className={`result-${r.toLowerCase()}`}>{r}</span>}
      {g.status !== 'scheduled' && <span className="game-score">{g.ourScore}–{g.oppScore}</span>}
      <Icon name="chevron" size={18} />
    </Link>
  );
}

export function GamesPage() {
  const { team, season } = useTeam();
  const { games, isPending, error } = useGamesList(team?.id, season?.id);
  if (!team) return null;
  const live = games.filter((g) => g.status === 'live');
  const upcoming = games.filter((g) => g.status === 'scheduled');
  const final = games.filter((g) => g.status === 'final');
  const record = final.reduce((acc, g) => { const r = resultOf(g); if (r) acc[r]++; return acc; }, { W: 0, L: 0, T: 0 });
  const section = (title: string, list: typeof games) => list.length > 0 && (
    <section style={{ marginBottom: 24 }}>
      <h2 style={{ marginBottom: 10 }}>{title}</h2>
      <div style={{ display: 'grid', gap: 8 }}>{list.map((g) => <GameRow key={g.id} g={g} />)}</div>
    </section>
  );
  return (
    <div className="page">
      <div className="page-head">
        <div><div className="eyebrow">{season?.name}</div><h1>Games</h1>
          {final.length > 0 && <div className="muted" style={{ marginTop: 4 }}>Record {record.W}–{record.L}{record.T ? `–${record.T}` : ''}</div>}</div>
        {team.role !== 'viewer' && <Link className="btn btn-primary" to="/games/new"><Icon name="plus" />New game</Link>}
      </div>
      {error && !games.length && <div className="alert alert-error">{(error as Error).message}</div>}
      {isPending ? <p className="muted">Loading games…</p> : games.length === 0 ? (
        <div className="card empty"><h3>No games this season</h3><p style={{ margin: 0 }}>Set up a game to start tracking live statistics.</p>
          {team.role !== 'viewer' && <Link className="btn btn-primary" to="/games/new">New game</Link>}</div>
      ) : (<>{section('Live', live)}{section('Upcoming', upcoming)}{section('Completed', final)}</>)}
    </div>
  );
}
