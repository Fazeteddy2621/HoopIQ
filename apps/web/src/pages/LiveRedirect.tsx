import { Navigate } from 'react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../lib/db.ts';
import { useTeam } from '../lib/session.tsx';
import { useGamesList } from './GamesPage.tsx';

/** "Live Game": resume the game in progress, or set up a new one. */
export function LiveRedirect() {
  const { team, season } = useTeam();
  const local = useLiveQuery(async () => (team ? (await db.games.where('teamId').equals(team.id).toArray()).filter((g) => g.status === 'live') : []), [team?.id]);
  const { games, isPending } = useGamesList(team?.id, season?.id);
  if (local === undefined || (isPending && !local.length)) return <div className="page"><p className="muted">Loading…</p></div>;
  const liveGame = local.sort((a, b) => b.localUpdatedAt - a.localUpdatedAt)[0] ?? games.find((g) => g.status === 'live');
  return <Navigate to={liveGame ? `/games/${liveGame.id}/live` : '/games/new'} replace />;
}
