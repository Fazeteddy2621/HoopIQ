import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { points, reb, fgm, fga, formatMinutes, gameLogCsv } from '@hoopiq/shared';
import { cachedGet, errorMessage } from '../lib/api.ts';
import { useTeam } from '../lib/session.tsx';
import type { Player } from '../lib/types.ts';
import { usePlayerStats, downloadCsv, fileSafe, fmt1, pct1, shortDate } from '../lib/stats.ts';
import { TrendChart } from './TrendChart.tsx';
import { useSeasonPick, SeasonSelect } from './StatsBits.tsx';
import { NoteList, NoteModal, usePendingNotes, pendingToListed, type ServerNote } from './Notes.tsx';
import { usePlayerOptions, useGameOptions } from '../pages/NotesPage.tsx';
import { Icon } from './Icon.tsx';

export function PlayerSeasonSection({ player }: { player: Player }) {
  const { seasons } = useTeam();
  const [seasonId, setSeasonId] = useSeasonPick();
  const q = usePlayerStats(player.id, seasonId || undefined);
  const seasonName = seasonId ? seasons.find((s) => s.id === seasonId)?.name ?? 'Season' : 'All seasons';
  const s = q.data?.player;
  const t = s?.totals;

  return (
    <section className="card">
      <div className="card-head" style={{ flexWrap: 'wrap' }}>
        <h2>Season statistics</h2>
        <div className="toolbar">
          <SeasonSelect value={seasonId} onChange={setSeasonId} />
          {s && s.games > 0 && (
            <>
              <button className="btn btn-ghost btn-sm" onClick={() => downloadCsv(`${fileSafe(`${player.firstName} ${player.lastName}`)}-${fileSafe(seasonName)}-game-log.csv`, gameLogCsv(s))}><Icon name="download" size={16} />Game log CSV</button>
              <Link className="btn btn-ghost btn-sm" to={`/reports/player/${player.id}${seasonId ? `?seasonId=${seasonId}` : ''}`}><Icon name="report" size={16} />Season report</Link>
            </>
          )}
        </div>
      </div>
      {q.isPending ? <p className="muted" style={{ margin: 0 }}>Loading…</p>
        : q.isError ? <div className="alert alert-error">{errorMessage(q.error)}</div>
        : !s || !t || s.games === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            No completed games {seasonId ? 'this season' : 'yet'}{q.data?.teamGames ? ` (the team has played ${q.data.teamGames})` : ''}.
            Statistics appear once {player.firstName} plays in a game that has been ended in the live tracker.
          </p>
        ) : (
          <>
            <div className="grid grid-stats" data-testid="player-tiles" style={{ marginBottom: 16 }}>
              {([
                ['Games', String(s.games), `${s.starts} started`],
                ['Points / game', fmt1(s.perGame.pts), `${points(t)} total`],
                ['Rebounds / game', fmt1(s.perGame.reb), `${t.oreb} off · ${t.dreb} def`],
                ['Assists / game', fmt1(s.perGame.ast), `${t.ast} total`],
                ['Minutes / game', fmt1(s.perGame.min), formatMinutes(s.minutesMs)],
                ['FG%', pct1(s.fgPct), `${fgm(t)}-${fga(t)}`],
                ['3P%', pct1(s.fg3Pct), `${t.fg3m}-${t.fg3a}`],
                ['FT%', pct1(s.ftPct), `${t.ftm}-${t.fta}`],
                ['Steals / game', fmt1(s.perGame.stl), `${t.stl} total`],
                ['Blocks / game', fmt1(s.perGame.blk), `${t.blk} total`],
                ['Turnovers / game', fmt1(s.perGame.tov), `${t.tov} total`],
                ['Fouls / game', fmt1(s.perGame.pf), `${t.pf} total`],
              ] as const).map(([l, v, h]) => <div key={l} className="stat-tile"><div className="label">{l}</div><div className="value">{v}</div><div className="hint">{h}</div></div>)}
            </div>
            <TrendChart title="Points by game" points={s.gameLog.map((e) => ({ label: shortDate(e.scheduledAt), sublabel: `${e.homeAway === 'away' ? '@' : 'vs'} ${e.opponent}` }))}
              series={[{ name: 'Points', values: s.gameLog.map((e) => points(e.line)) }]} reference={{ label: 'Avg', value: s.perGame.pts }} />
            <h3 style={{ margin: '20px 0 8px', fontSize: 15 }}>Game log</h3>
            <div className="table-wrap">
              <table className="box" data-testid="game-log">
                <thead><tr><th>Game</th><th>Result</th><th>MIN</th><th>PTS</th><th>FG</th><th>3PT</th><th>FT</th><th>REB</th><th>AST</th><th>STL</th><th>BLK</th><th>TO</th><th>PF</th></tr></thead>
                <tbody>
                  {[...s.gameLog].reverse().map((e) => (
                    <tr key={e.gameId}>
                      <td><Link to={`/games/${e.gameId}`}>{shortDate(e.scheduledAt)} {e.homeAway === 'away' ? '@' : 'vs'} {e.opponent}</Link>{e.starter ? <span className="subtle"> · S</span> : null}</td>
                      <td><span className={`result-${e.result.toLowerCase()}`}>{e.result}</span> {e.ourScore}–{e.oppScore}</td>
                      <td>{formatMinutes(e.minutesMs)}</td><td><b>{points(e.line)}</b></td>
                      <td>{fgm(e.line)}-{fga(e.line)}</td><td>{e.line.fg3m}-{e.line.fg3a}</td><td>{e.line.ftm}-{e.line.fta}</td>
                      <td>{reb(e.line)}</td><td>{e.line.ast}</td><td>{e.line.stl}</td><td>{e.line.blk}</td><td>{e.line.tov}</td><td>{e.line.pf}</td>
                    </tr>
                  ))}
                  <tr className="total">
                    <td>Season ({s.games} GP)</td><td /><td>{formatMinutes(s.minutesMs)}</td><td>{points(t)}</td>
                    <td>{fgm(t)}-{fga(t)}</td><td>{t.fg3m}-{t.fg3a}</td><td>{t.ftm}-{t.fta}</td>
                    <td>{reb(t)}</td><td>{t.ast}</td><td>{t.stl}</td><td>{t.blk}</td><td>{t.tov}</td><td>{t.pf}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </>
        )}
    </section>
  );
}

/** Coaching notes about this player (any category), newest first, with quick add. */
export function PlayerNotesSection({ player, canEdit }: { player: Player; canEdit: boolean }) {
  const [adding, setAdding] = useState(false);
  const players = usePlayerOptions(player.teamId);
  const games = useGameOptions(player.teamId);
  const pending = usePendingNotes(player.teamId);
  const q = useQuery({
    queryKey: ['notes', player.teamId, { playerId: player.id }],
    queryFn: () => cachedGet<{ notes: ServerNote[]; more: boolean }>(`/teams/${player.teamId}/notes?playerId=${player.id}&limit=20`),
  });
  const serverIds = new Set((q.data?.notes ?? []).map((n) => n.id));
  const notes = [
    ...pending.filter((n) => n.playerId === player.id && !serverIds.has(n.id)).map((n) => pendingToListed(n, players, games)),
    ...(q.data?.notes ?? []),
  ];
  return (
    <section className="card">
      <div className="card-head">
        <h2>Coaching notes</h2>
        <div className="toolbar">
          {q.data?.more && <Link to="/notes" className="subtle">All notes</Link>}
          {canEdit && <button className="btn btn-ghost btn-sm" onClick={() => setAdding(true)}><Icon name="plus" size={16} />Add note</button>}
        </div>
      </div>
      {q.isPending && !notes.length ? <p className="muted" style={{ margin: 0 }}>Loading…</p>
        : q.isError && !notes.length ? <div className="alert alert-error">{errorMessage(q.error)}</div>
        : <NoteList notes={notes} canEdit={canEdit} players={players} games={games} hide={['player']} />}
      {adding && <NoteModal teamId={player.teamId} players={players} games={games} defaults={{ playerId: player.id, category: 'player_observation' }} onClose={() => setAdding(false)} />}
    </section>
  );
}
