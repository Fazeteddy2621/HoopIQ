import { useState } from 'react';
import { Link } from 'react-router';
import { seasonStatsCsv, turnoverCsv } from '@hoopiq/shared';
import { useTeam } from '../lib/session.tsx';
import { useSeasonStats, nameLookup, downloadCsv, fileSafe, shortDate } from '../lib/stats.ts';
import { errorMessage } from '../lib/api.ts';
import { TrendChart } from '../components/TrendChart.tsx';
import {
  useSeasonPick, SeasonSelect, Leaderboard, CompareTable, playerCompareRows, gameCompareRows, PeriodTable, TurnoverReport, TeamTiles, gameLabel,
} from '../components/StatsBits.tsx';
import { Icon } from '../components/Icon.tsx';

export function StatsPage() {
  const { team, seasons } = useTeam();
  const [seasonId, setSeasonId] = useSeasonPick();
  const q = useSeasonStats(team?.id, seasonId || undefined);
  const [pa, setPa] = useState('');
  const [pb, setPb] = useState('');
  const [ga, setGa] = useState('');
  const [gb, setGb] = useState('');
  if (!team) return null;
  const seasonName = seasonId ? seasons.find((s) => s.id === seasonId)?.name ?? 'Season' : 'All seasons';

  const head = (
    <div className="page-head">
      <div><div className="eyebrow">{seasonName}</div><h1>Statistics</h1></div>
      <div className="toolbar">
        <SeasonSelect value={seasonId} onChange={setSeasonId} />
        {q.data && q.data.season.games.length > 0 && (
          <>
            <button className="btn btn-ghost" onClick={() => downloadCsv(`${fileSafe(team.name)}-${fileSafe(seasonName)}-stats.csv`, seasonStatsCsv(q.data.season, nameLookup(q.data.players)))}>
              <Icon name="download" />Stats CSV
            </button>
            <button className="btn btn-ghost" onClick={() => downloadCsv(`${fileSafe(team.name)}-${fileSafe(seasonName)}-turnovers.csv`, turnoverCsv(q.data.season, nameLookup(q.data.players)))}>
              <Icon name="download" />Turnovers CSV
            </button>
            <Link className="btn btn-primary" to={`/reports/season${seasonId ? `?seasonId=${seasonId}` : ''}`}><Icon name="report" />Season report</Link>
          </>
        )}
      </div>
    </div>
  );

  if (q.isPending) return <div className="page">{head}<p className="muted">Loading…</p></div>;
  if (q.isError) return <div className="page">{head}<div className="alert alert-error">{errorMessage(q.error)}</div></div>;
  const { season, players } = q.data;
  const names = nameLookup(players);
  const n = season.games.length;

  if (!n) {
    return (
      <div className="page">{head}
        <div className="card empty">
          <h3>No completed games{seasonId ? ' this season' : ''}</h3>
          <p style={{ margin: 0 }}>Season statistics include final games only. Finish a game in the live tracker to see team and player stats here.</p>
          <Link className="btn btn-primary" to="/live">Go to live game</Link>
        </div>
      </div>
    );
  }

  const ranked = season.players;
  const A = ranked.find((p) => p.playerId === pa);
  const B = ranked.find((p) => p.playerId === pb);
  const GA = season.games.find((g) => g.id === ga);
  const GB = season.games.find((g) => g.id === gb);
  const pname = (id: string) => { const x = names(id); return x ? `#${x.jerseyNumber} ${x.firstName} ${x.lastName}` : 'Unknown player'; };

  return (
    <div className="page">
      {head}
      <TeamTiles season={season} />

      <section className="card" style={{ margin: '16px 0' }}>
        <TrendChart title="Points by game" points={season.games.map((g) => ({ label: shortDate(g.scheduledAt), sublabel: `${g.homeAway === 'away' ? '@' : 'vs'} ${g.opponent} · ${g.result}` }))}
          series={[{ name: team.shortName ?? team.name, values: season.games.map((g) => g.ourScore) }, { name: 'Opponent', values: season.games.map((g) => g.oppScore) }]} />
      </section>

      <section className="card" style={{ marginBottom: 16 }}>
        <div className="card-head"><h2>Player leaderboard</h2><span className="subtle">{ranked.length} players · {n} games</span></div>
        <Leaderboard players={ranked} names={names} />
      </section>

      <div className="grid grid-2" style={{ marginBottom: 16 }}>
        <section className="card">
          <div className="card-head"><h2>Scoring by period</h2></div>
          <PeriodTable season={season} periods={team.settings.periods} />
        </section>
        <section className="card">
          <div className="card-head"><h2>Results</h2></div>
          <div className="list">
            {[...season.games].reverse().map((g) => (
              <Link key={g.id} to={`/games/${g.id}`} className="list-row" style={{ color: 'inherit' }}>
                <span className={`result-${g.result!.toLowerCase()}`} style={{ width: 18, fontWeight: 700 }}>{g.result}</span>
                <span style={{ flex: 1 }}>{gameLabel(g)}</span>
                <b style={{ fontVariantNumeric: 'tabular-nums' }}>{g.ourScore}–{g.oppScore}</b>
              </Link>
            ))}
          </div>
        </section>
      </div>

      <section className="card" style={{ marginBottom: 16 }}>
        <div className="card-head"><h2>Turnovers</h2><span className="subtle">by type and by player</span></div>
        <TurnoverReport season={season} names={names} />
      </section>

      <div className="grid grid-2">
        <section className="card">
          <div className="card-head"><h2>Compare players</h2></div>
          <div className="form-grid" style={{ marginBottom: 12 }}>
            <select className="input" aria-label="First player" value={pa} onChange={(e) => setPa(e.target.value)}>
              <option value="">Choose a player</option>{ranked.map((p) => <option key={p.playerId} value={p.playerId}>{pname(p.playerId)}</option>)}
            </select>
            <select className="input" aria-label="Second player" value={pb} onChange={(e) => setPb(e.target.value)}>
              <option value="">Choose a player</option>{ranked.map((p) => <option key={p.playerId} value={p.playerId}>{pname(p.playerId)}</option>)}
            </select>
          </div>
          {A && B ? <CompareTable aName={pname(A.playerId)} bName={pname(B.playerId)} rows={playerCompareRows(A, B)} />
            : <p className="muted" style={{ margin: 0 }}>Pick two players to compare their season per-game numbers and shooting.</p>}
        </section>
        <section className="card">
          <div className="card-head"><h2>Compare games</h2></div>
          <div className="form-grid" style={{ marginBottom: 12 }}>
            <select className="input" aria-label="First game" value={ga} onChange={(e) => setGa(e.target.value)}>
              <option value="">Choose a game</option>{season.games.map((g) => <option key={g.id} value={g.id}>{gameLabel(g)}</option>)}
            </select>
            <select className="input" aria-label="Second game" value={gb} onChange={(e) => setGb(e.target.value)}>
              <option value="">Choose a game</option>{season.games.map((g) => <option key={g.id} value={g.id}>{gameLabel(g)}</option>)}
            </select>
          </div>
          {GA && GB ? <CompareTable aName={gameLabel(GA)} bName={gameLabel(GB)}
            rows={gameCompareRows({ line: GA.team, score: GA.ourScore, opp: GA.oppScore }, { line: GB.team, score: GB.ourScore, opp: GB.oppScore })} />
            : <p className="muted" style={{ margin: 0 }}>Pick two games to compare team statistics side by side.</p>}
        </section>
      </div>
      <p className="subtle" style={{ marginTop: 16 }}>Season statistics include final games only. Percentages are calculated from total makes and attempts, never averaged.</p>
    </div>
  );
}
