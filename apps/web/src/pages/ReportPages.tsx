import { useMemo, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import {
  points, reb, fgm, fga, formatMinutes, periodLabel, formatClock, activeEvents, NOTE_CATEGORY_LABELS, TURNOVER_TYPES, TURNOVER_LABELS,
  type PlayerSeason, type StatLine, type PlayerInfo,
} from '@hoopiq/shared';
import { cachedGet, errorMessage } from '../lib/api.ts';
import { useTeam } from '../lib/session.tsx';
import type { Player } from '../lib/types.ts';
import { useSeasonStats, usePlayerStats, nameLookup, fmt1, pct1, shortDate } from '../lib/stats.ts';
import { useLocalGame, useLiveState } from '../lib/useGame.ts';
import { LogoMark, Wordmark } from '../components/Logo.tsx';
import { Icon } from '../components/Icon.tsx';
import { TrendChart } from '../components/TrendChart.tsx';
import { TeamTiles, PeriodTable, TurnoverReport, gameLabel } from '../components/StatsBits.tsx';
import { BoxScoreTable, PeriodScores } from '../components/BoxScore.tsx';
import type { ServerNote } from '../components/Notes.tsx';
import { describe } from './LiveGamePage.tsx';

/**
 * Printable, HoopIQ-branded reports. "Print / Save as PDF" uses the system print dialog, which
 * offers Save as PDF on Mac, Windows, iPad and iPhone; print styles strip navigation and use a
 * white page. All numbers come from the same stats engine as the rest of the app.
 */
function ReportShell({ title, subtitle, children, ready }: { title: string; subtitle: string; children: ReactNode; ready: boolean }) {
  const { team } = useTeam();
  const navigate = useNavigate();
  return (
    <div className="report">
      <div className="report-bar no-print">
        <button className="btn btn-ghost" onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/'))}><Icon name="back" />Back</button>
        <button className="btn btn-primary" onClick={() => window.print()} disabled={!ready}><Icon name="print" />Print / Save as PDF</button>
      </div>
      <article className="report-sheet" data-testid="report">
        <header className="report-brand">
          <div>
            <div className="subtle">{team?.name}</div>
            <h1>{title}</h1>
            <div className="muted">{subtitle}</div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><LogoMark size={36} /><Wordmark size={20} /></div>
        </header>
        {children}
        <footer className="report-foot">
          Generated {new Date().toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })} · HoopIQ Basketball Tracker.
          Season figures include final games only; shooting percentages are calculated from total makes and attempts.
        </footer>
      </article>
    </div>
  );
}

const Loading = ({ error }: { error?: unknown }) => (
  <div className="report"><div className="report-sheet">{error ? <div className="alert alert-error">{errorMessage(error)}</div> : <p className="muted">Loading…</p>}</div></div>
);

const name = (n: PlayerInfo | undefined) => (n ? `#${n.jerseyNumber} ${n.firstName} ${n.lastName}` : 'Unknown player');
const shots = (m: number, a: number, p: number | null) => `${m}-${a} (${pct1(p)})`;

function SeasonPlayersTable({ players, names }: { players: PlayerSeason[]; names: (id: string) => PlayerInfo | undefined }) {
  const rows = [...players].sort((a, b) => b.perGame.pts - a.perGame.pts);
  return (
    <div className="table-wrap">
      <table className="box">
        <thead><tr><th>Player</th><th>GP</th><th>GS</th><th>MIN/g</th><th>PTS/g</th><th>REB/g</th><th>AST/g</th><th>STL/g</th><th>BLK/g</th><th>TO/g</th><th>FG</th><th>3PT</th><th>FT</th></tr></thead>
        <tbody>{rows.map((p) => (
          <tr key={p.playerId}>
            <td>{name(names(p.playerId))}</td><td>{p.games}</td><td>{p.starts}</td><td>{fmt1(p.perGame.min)}</td><td><b>{fmt1(p.perGame.pts)}</b></td>
            <td>{fmt1(p.perGame.reb)}</td><td>{fmt1(p.perGame.ast)}</td><td>{fmt1(p.perGame.stl)}</td><td>{fmt1(p.perGame.blk)}</td><td>{fmt1(p.perGame.tov)}</td>
            <td>{shots(fgm(p.totals), fga(p.totals), p.fgPct)}</td><td>{shots(p.totals.fg3m, p.totals.fg3a, p.fg3Pct)}</td><td>{shots(p.totals.ftm, p.totals.fta, p.ftPct)}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

export function SeasonReportPage() {
  const { team, seasons } = useTeam();
  const [params] = useSearchParams();
  const seasonId = params.get('seasonId') ?? undefined;
  const q = useSeasonStats(team?.id, seasonId);
  if (!team || q.isPending || q.isError) return <Loading error={q.error} />;
  const { season, players } = q.data;
  const names = nameLookup(players);
  const seasonName = seasonId ? seasons.find((s) => s.id === seasonId)?.name ?? 'Season' : 'All seasons';
  return (
    <ReportShell title="Team season report" subtitle={`${seasonName} · ${season.games.length} final games`} ready>
      {!season.games.length ? <p className="muted">No completed games in this period.</p> : (
        <>
          <section className="report-section"><TeamTiles season={season} /></section>
          <section className="report-section">
            <h2>Results</h2>
            <div className="table-wrap"><table className="box">
              <thead><tr><th>Game</th><th>Result</th><th>Score</th><th>FG</th><th>3PT</th><th>FT</th><th>REB</th><th>AST</th><th>TO</th></tr></thead>
              <tbody>{season.games.map((g) => (
                <tr key={g.id}><td>{gameLabel(g)}</td><td>{g.result}</td><td>{g.ourScore}–{g.oppScore}</td>
                  <td>{fgm(g.team)}-{fga(g.team)}</td><td>{g.team.fg3m}-{g.team.fg3a}</td><td>{g.team.ftm}-{g.team.fta}</td>
                  <td>{reb(g.team)}</td><td>{g.team.ast}</td><td>{g.team.tov}</td></tr>
              ))}</tbody>
            </table></div>
          </section>
          <section className="report-section">
            <h2>Scoring trend</h2>
            <TrendChart title="Points by game" points={season.games.map((g) => ({ label: shortDate(g.scheduledAt), sublabel: `${g.homeAway === 'away' ? '@' : 'vs'} ${g.opponent}` }))}
              series={[{ name: team.shortName ?? team.name, values: season.games.map((g) => g.ourScore) }, { name: 'Opponent', values: season.games.map((g) => g.oppScore) }]} height={200} fixedWidth={700} />
          </section>
          <section className="report-section"><h2>Players</h2><SeasonPlayersTable players={season.players} names={names} /></section>
          <section className="report-section"><h2>Quarter report · scoring by period</h2><PeriodTable season={season} periods={team.settings.periods} /></section>
          <section className="report-section"><h2>Turnover report</h2><TurnoverReport season={season} names={names} /></section>
        </>
      )}
    </ReportShell>
  );
}

function usePlayer(id: string | undefined) {
  return useQuery({ queryKey: ['player', id], enabled: !!id, queryFn: () => cachedGet<{ player: Player }>(`/players/${id}`).then((r) => r.player) });
}
function usePlayerNotes(teamId: string | undefined, playerId: string | undefined, gameId?: string) {
  return useQuery({
    queryKey: ['notes', teamId, { playerId, gameId, report: true }],
    enabled: !!teamId && !!playerId,
    queryFn: () => cachedGet<{ notes: ServerNote[] }>(`/teams/${teamId}/notes?playerId=${playerId}${gameId ? `&gameId=${gameId}` : ''}&limit=20`).then((r) => r.notes),
  });
}
function NotesBlock({ notes }: { notes: { id: string; noteDate: string; category: keyof typeof NOTE_CATEGORY_LABELS; body: string }[] }) {
  if (!notes.length) return <p className="muted">No notes.</p>;
  return <div>{notes.map((n) => <div key={n.id} className="note"><div className="note-meta"><span>{n.noteDate.slice(0, 10)}</span><span className="badge">{NOTE_CATEGORY_LABELS[n.category]}</span></div><div className="note-body">{n.body}</div></div>)}</div>;
}

export function PlayerReportPage() {
  const { id } = useParams();
  const { team, seasons } = useTeam();
  const [params] = useSearchParams();
  const seasonId = params.get('seasonId') ?? undefined;
  const p = usePlayer(id);
  const s = usePlayerStats(id, seasonId);
  const notes = usePlayerNotes(team?.id, id);
  if (p.isPending || s.isPending || p.isError || s.isError) return <Loading error={p.error ?? s.error} />;
  const pl = p.data;
  const ps = s.data.player;
  const t = ps.totals;
  const seasonName = seasonId ? seasons.find((x) => x.id === seasonId)?.name ?? 'Season' : 'All seasons';
  return (
    <ReportShell title={`${pl.firstName} ${pl.lastName}`} subtitle={`Player season report · #${pl.jerseyNumber}${pl.position ? ` · ${pl.position}` : ''} · ${seasonName}`} ready>
      {ps.games === 0 ? <p className="muted">No completed games in this period.</p> : (
        <>
          <section className="report-section">
            <div className="grid grid-stats">
              {([
                ['Games', `${ps.games}`, `${ps.starts} started`], ['PTS / g', fmt1(ps.perGame.pts), `${points(t)} total`],
                ['REB / g', fmt1(ps.perGame.reb), `${t.oreb} off · ${t.dreb} def`], ['AST / g', fmt1(ps.perGame.ast), `${t.ast} total`],
                ['MIN / g', fmt1(ps.perGame.min), formatMinutes(ps.minutesMs)], ['FG%', pct1(ps.fgPct), `${fgm(t)}-${fga(t)}`],
                ['3P%', pct1(ps.fg3Pct), `${t.fg3m}-${t.fg3a}`], ['FT%', pct1(ps.ftPct), `${t.ftm}-${t.fta}`],
                ['STL / g', fmt1(ps.perGame.stl), `${t.stl} total`], ['BLK / g', fmt1(ps.perGame.blk), `${t.blk} total`],
                ['TO / g', fmt1(ps.perGame.tov), `${t.tov} total`], ['PF / g', fmt1(ps.perGame.pf), `${t.pf} total`],
              ] as const).map(([l, v, h]) => <div key={l} className="stat-tile"><div className="label">{l}</div><div className="value">{v}</div><div className="hint">{h}</div></div>)}
            </div>
          </section>
          <section className="report-section">
            <h2>Scoring trend</h2>
            <TrendChart title="Points by game" points={ps.gameLog.map((e) => ({ label: shortDate(e.scheduledAt), sublabel: `${e.homeAway === 'away' ? '@' : 'vs'} ${e.opponent}` }))}
              series={[{ name: 'Points', values: ps.gameLog.map((e) => points(e.line)) }]} reference={{ label: 'Avg', value: ps.perGame.pts }} height={200} fixedWidth={700} />
          </section>
          <section className="report-section">
            <h2>Game log</h2>
            <div className="table-wrap"><table className="box">
              <thead><tr><th>Game</th><th>Result</th><th>MIN</th><th>PTS</th><th>FG</th><th>3PT</th><th>FT</th><th>REB</th><th>AST</th><th>STL</th><th>BLK</th><th>TO</th><th>PF</th></tr></thead>
              <tbody>{ps.gameLog.map((e) => (
                <tr key={e.gameId}><td>{gameLabel(e)}{e.starter ? ' · S' : ''}</td><td>{e.result} {e.ourScore}–{e.oppScore}</td><td>{formatMinutes(e.minutesMs)}</td><td><b>{points(e.line)}</b></td>
                  <td>{fgm(e.line)}-{fga(e.line)}</td><td>{e.line.fg3m}-{e.line.fg3a}</td><td>{e.line.ftm}-{e.line.fta}</td><td>{reb(e.line)}</td>
                  <td>{e.line.ast}</td><td>{e.line.stl}</td><td>{e.line.blk}</td><td>{e.line.tov}</td><td>{e.line.pf}</td></tr>
              ))}</tbody>
            </table></div>
          </section>
        </>
      )}
      <section className="report-section"><h2>Coaching notes</h2>{notes.isError ? <p className="muted">Notes are unavailable offline.</p> : <NotesBlock notes={notes.data ?? []} />}</section>
    </ReportShell>
  );
}

function TeamGameSummary({ line }: { line: StatLine }) {
  const tiles: [string, string][] = [
    ['FG', `${fgm(line)}-${fga(line)} (${pct1(fga(line) ? fgm(line) / fga(line) : null)})`],
    ['3PT', `${line.fg3m}-${line.fg3a} (${pct1(line.fg3a ? line.fg3m / line.fg3a : null)})`],
    ['FT', `${line.ftm}-${line.fta} (${pct1(line.fta ? line.ftm / line.fta : null)})`],
    ['Rebounds', `${reb(line)} (${line.oreb} off)`], ['Assists', String(line.ast)], ['Steals', String(line.stl)],
    ['Blocks', String(line.blk)], ['Turnovers', String(line.tov)], ['Fouls', String(line.pf)],
  ];
  return <div className="grid grid-stats">{tiles.map(([l, v]) => <div key={l} className="stat-tile"><div className="label">{l}</div><div className="value" style={{ fontSize: 18 }}>{v}</div></div>)}</div>;
}

export function GameReportPage() {
  const { id = '', playerId } = useParams();
  const { team } = useTeam();
  const data = useLocalGame(id);
  const live = useLiveState(data.game, data.events, Date.now());
  const rosterMap = useMemo(() => new Map((data.game?.roster ?? []).map((r) => [r.playerId, r])), [data.game?.roster]);
  if (data.loading) return <Loading />;
  if (!data.game || !live) return <Loading error={new Error(data.notFound ? 'Game not found' : data.error ?? 'Game unavailable')} />;
  const g = data.game;
  const box = live.box;
  const when = new Date(g.scheduledAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const result = g.status === 'final' ? (box.ourScore > box.oppScore ? 'Win' : box.ourScore < box.oppScore ? 'Loss' : 'Tie') : g.status === 'live' ? 'In progress' : 'Not started';
  const opp = `${g.homeAway === 'away' ? '@' : 'vs'} ${g.opponent}`;

  if (playerId) {
    const r = rosterMap.get(playerId);
    if (!r) return <Loading error={new Error('This player was not on the game roster')} />;
    const line = box.players.get(playerId);
    const plays = activeEvents(data.events).filter((e) => e.playerId === playerId && e.type !== 'SUB_IN' && e.type !== 'SUB_OUT')
      .sort((a, b) => a.period - b.period || b.clockMs - a.clockMs);
    const notes = data.notes.filter((n) => n.playerId === playerId);
    return (
      <ReportShell title={`${r.firstName} ${r.lastName}`} subtitle={`Player game report · #${r.jerseyNumber} · ${opp} · ${when} · ${result} ${box.ourScore}–${box.oppScore}`} ready>
        <section className="report-section">
          {line ? (
            <div className="grid grid-stats">
              {([
                ['Points', String(points(line))], ['Minutes', formatMinutes(live.minutes.minutesMs.get(playerId) ?? 0)],
                ['FG', `${fgm(line)}-${fga(line)}`], ['3PT', `${line.fg3m}-${line.fg3a}`], ['FT', `${line.ftm}-${line.fta}`],
                ['Rebounds', `${reb(line)}`], ['Assists', String(line.ast)], ['Steals', String(line.stl)], ['Blocks', String(line.blk)],
                ['Turnovers', String(line.tov)], ['Fouls', String(line.pf)],
              ] as const).map(([l, v]) => <div key={l} className="stat-tile"><div className="label">{l}</div><div className="value">{v}</div></div>)}
            </div>
          ) : <p className="muted">No statistics recorded for this player in this game.</p>}
          {line && line.tov > 0 && <p className="subtle">Turnovers: {TURNOVER_TYPES.filter((k) => line.tovByType[k] > 0).map((k) => `${TURNOVER_LABELS[k]} ${line.tovByType[k]}`).join(' · ')}</p>}
        </section>
        <section className="report-section">
          <h2>Plays</h2>
          {!plays.length ? <p className="muted">No plays.</p> : (
            <div className="table-wrap"><table className="box"><thead><tr><th>Time</th><th>Play</th></tr></thead>
              <tbody>{plays.map((e) => <tr key={e.id}><td>{periodLabel(g.settings, e.period)} {formatClock(e.clockMs)}</td><td style={{ textAlign: 'left' }}>{describe(e, rosterMap)}</td></tr>)}</tbody>
            </table></div>
          )}
        </section>
        <section className="report-section"><h2>Notes</h2><NotesBlock notes={notes} /></section>
      </ReportShell>
    );
  }

  const names = nameLookup(g.roster);
  const byPlayerTov = g.roster.map((r) => ({ r, l: box.players.get(r.playerId) })).filter((x) => x.l && x.l.tov > 0);
  return (
    <ReportShell title={`${opp} · ${box.ourScore}–${box.oppScore}`} subtitle={`Team game report · ${when}${g.location ? ` · ${g.location}` : ''} · ${result}`} ready>
      <section className="report-section"><h2>Scoring by period</h2><PeriodScores box={box} settings={g.settings} opponent={g.opponent} teamName={team?.name ?? 'Us'} /></section>
      <section className="report-section"><h2>Team statistics</h2><TeamGameSummary line={box.team} /></section>
      <section className="report-section"><h2>Box score</h2><BoxScoreTable roster={g.roster} box={box} minutes={live.minutes.minutesMs} /></section>
      <section className="report-section">
        <h2>Turnover report</h2>
        {!box.team.tov ? <p className="muted">No turnovers.</p> : (
          <div className="table-wrap"><table className="box">
            <thead><tr><th>Player</th>{TURNOVER_TYPES.filter((k) => box.team.tovByType[k] > 0).map((k) => <th key={k}>{TURNOVER_LABELS[k]}</th>)}<th>Total</th></tr></thead>
            <tbody>
              {byPlayerTov.map(({ r, l }) => <tr key={r.playerId}><td>{name(names(r.playerId))}</td>{TURNOVER_TYPES.filter((k) => box.team.tovByType[k] > 0).map((k) => <td key={k}>{l!.tovByType[k]}</td>)}<td>{l!.tov}</td></tr>)}
              {box.unattributed.tov > 0 && <tr className="dim"><td>Team (unattributed)</td>{TURNOVER_TYPES.filter((k) => box.team.tovByType[k] > 0).map((k) => <td key={k}>{box.unattributed.tovByType[k]}</td>)}<td>{box.unattributed.tov}</td></tr>}
              <tr className="total"><td>Total</td>{TURNOVER_TYPES.filter((k) => box.team.tovByType[k] > 0).map((k) => <td key={k}>{box.team.tovByType[k]}</td>)}<td>{box.team.tov}</td></tr>
            </tbody>
          </table></div>
        )}
      </section>
      <section className="report-section"><h2>Notes</h2><NotesBlock notes={data.notes} /></section>
      <section className="report-section no-print">
        <h2>Player game reports</h2>
        <div className="toolbar">{g.roster.map((r) => <Link key={r.playerId} className="btn btn-ghost btn-sm" to={`/reports/game/${g.id}/player/${r.playerId}`}>#{r.jerseyNumber} {r.firstName}</Link>)}</div>
      </section>
    </ReportShell>
  );
}
