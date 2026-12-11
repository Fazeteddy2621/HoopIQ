import { useState } from 'react';
import { Link } from 'react-router';
import {
  points, reb, fgm, fga, formatMinutes, rankBy, metricValue, TURNOVER_TYPES, TURNOVER_LABELS,
  type LeaderboardMetric, type PlayerSeason, type SeasonLine, type StatLine, type TeamSeason, type PlayerInfo,
} from '@hoopiq/shared';
import { useTeam } from '../lib/session.tsx';
import { fmt1, pct1, shortDate } from '../lib/stats.ts';

/** Season picker: the team's seasons plus "All seasons". Value '' = all. */
export function useSeasonPick() {
  const { season } = useTeam();
  return useState<string>(season?.id ?? '');
}
export function SeasonSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { seasons } = useTeam();
  return (
    <select className="input" aria-label="Season" value={value} onChange={(e) => onChange(e.target.value)}>
      {seasons.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      <option value="">All seasons</option>
    </select>
  );
}

const shot = (m: number, a: number) => `${m}-${a}`;

const COLS: { key: LeaderboardMetric; label: string; title: string }[] = [
  { key: 'min', label: 'MIN', title: 'Minutes' },
  { key: 'pts', label: 'PTS', title: 'Points' },
  { key: 'reb', label: 'REB', title: 'Rebounds' },
  { key: 'ast', label: 'AST', title: 'Assists' },
  { key: 'stl', label: 'STL', title: 'Steals' },
  { key: 'blk', label: 'BLK', title: 'Blocks' },
  { key: 'tov', label: 'TO', title: 'Turnovers' },
  { key: 'fgPct', label: 'FG%', title: 'Field goal percentage' },
  { key: 'fg3Pct', label: '3P%', title: 'Three-point percentage' },
  { key: 'ftPct', label: 'FT%', title: 'Free throw percentage' },
];

/** Sortable player leaderboard. Shooting percentages are shown with makes-attempts so sample sizes are visible. */
export function Leaderboard({ players, names }: { players: PlayerSeason[]; names: (id: string) => PlayerInfo | undefined }) {
  const [sort, setSort] = useState<LeaderboardMetric>('pts');
  const [mode, setMode] = useState<'perGame' | 'total'>('perGame');
  const rows = rankBy(players, sort, mode);
  const val = (p: SeasonLine, k: LeaderboardMetric) => {
    const v = metricValue(p, k, mode);
    if (k === 'fgPct' || k === 'fg3Pct' || k === 'ftPct') return pct1(v);
    if (k === 'min') return mode === 'total' ? formatMinutes(p.minutesMs) : fmt1(v);
    return mode === 'total' ? String(v ?? 0) : fmt1(v);
  };
  const sample = (p: SeasonLine, k: LeaderboardMetric) => {
    const t = p.totals;
    if (k === 'fgPct') return shot(fgm(t), fga(t));
    if (k === 'fg3Pct') return shot(t.fg3m, t.fg3a);
    if (k === 'ftPct') return shot(t.ftm, t.fta);
    return null;
  };
  if (!players.length) return <p className="muted" style={{ margin: 0 }}>No player has appeared in a completed game yet.</p>;
  return (
    <>
      <div className="toolbar" style={{ marginBottom: 10 }}>
        <div className="segmented" role="group" aria-label="Totals or per game">
          <button aria-pressed={mode === 'perGame'} onClick={() => setMode('perGame')}>Per game</button>
          <button aria-pressed={mode === 'total'} onClick={() => setMode('total')}>Totals</button>
        </div>
        <span className="subtle">Sort by tapping a column. Percentages show makes-attempts.</span>
      </div>
      <div className="table-wrap">
        <table className="box" data-testid="leaderboard">
          <thead>
            <tr>
              <th>Player</th><th title="Games played">GP</th>
              {COLS.map((c) => (
                <th key={c.key} title={c.title}>
                  <button className="sort" aria-pressed={sort === c.key} aria-label={`Sort by ${c.title}`} onClick={() => setSort(c.key)}>{c.label}{sort === c.key ? ' ▾' : ''}</button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const n = names(p.playerId);
              return (
                <tr key={p.playerId}>
                  <td><Link to={`/players/${p.playerId}`}>{n ? `#${n.jerseyNumber} ${n.firstName} ${n.lastName}` : 'Unknown player'}</Link></td>
                  <td>{p.games}</td>
                  {COLS.map((c) => {
                    const s = sample(p, c.key);
                    return <td key={c.key} className={sort === c.key ? 'lead' : undefined}>{val(p, c.key)}{s ? <div className="subtle" style={{ fontSize: 11 }}>{s}</div> : null}</td>;
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

type Row = { label: string; a: string; b: string; av: number | null; bv: number | null; lowerIsBetter?: boolean };
/** Side-by-side comparison; the better value of each row is highlighted (not by color alone: it's bold + marked). */
export function CompareTable({ aName, bName, rows }: { aName: string; bName: string; rows: Row[] }) {
  return (
    <div className="compare" role="table" aria-label={`${aName} compared with ${bName}`}>
      <div className="a" role="columnheader">{aName}</div><div className="k" role="columnheader" /><div className="b" role="columnheader">{bName}</div>
      {rows.map((r) => {
        const better = r.av == null || r.bv == null || r.av === r.bv ? 0 : (r.lowerIsBetter ? r.av < r.bv : r.av > r.bv) ? -1 : 1;
        return (
          <div key={r.label} role="row" style={{ display: 'contents' }}>
            <div role="cell" className={`a ${better === -1 ? 'better' : ''}`}>{better === -1 ? '▸ ' : ''}{r.a}</div>
            <div role="cell" className="k">{r.label}</div>
            <div role="cell" className={`b ${better === 1 ? 'better' : ''}`}>{r.b}{better === 1 ? ' ◂' : ''}</div>
          </div>
        );
      })}
    </div>
  );
}

export function playerCompareRows(a: PlayerSeason, b: PlayerSeason): Row[] {
  const pg = (p: PlayerSeason, k: keyof PlayerSeason['perGame']) => p.perGame[k];
  const r = (label: string, k: keyof PlayerSeason['perGame'], lower = false): Row => ({ label, a: fmt1(pg(a, k)), b: fmt1(pg(b, k)), av: pg(a, k), bv: pg(b, k), lowerIsBetter: lower });
  const p = (label: string, av: number | null, bv: number | null, as: string, bs: string): Row => ({ label, a: `${pct1(av)} (${as})`, b: `${pct1(bv)} (${bs})`, av, bv });
  return [
    { label: 'Games', a: String(a.games), b: String(b.games), av: null, bv: null },
    r('Points / game', 'pts'), r('Rebounds / game', 'reb'), r('Assists / game', 'ast'), r('Steals / game', 'stl'),
    r('Blocks / game', 'blk'), r('Turnovers / game', 'tov', true), r('Minutes / game', 'min'),
    p('FG%', a.fgPct, b.fgPct, shot(fgm(a.totals), fga(a.totals)), shot(fgm(b.totals), fga(b.totals))),
    p('3P%', a.fg3Pct, b.fg3Pct, shot(a.totals.fg3m, a.totals.fg3a), shot(b.totals.fg3m, b.totals.fg3a)),
    p('FT%', a.ftPct, b.ftPct, shot(a.totals.ftm, a.totals.fta), shot(b.totals.ftm, b.totals.fta)),
  ];
}

export function gameCompareRows(a: { line: StatLine; score: number; opp: number }, b: { line: StatLine; score: number; opp: number }): Row[] {
  const n = (label: string, f: (l: StatLine) => number, lower = false): Row => ({ label, a: String(f(a.line)), b: String(f(b.line)), av: f(a.line), bv: f(b.line), lowerIsBetter: lower });
  const p = (label: string, m: (l: StatLine) => number, at: (l: StatLine) => number): Row => {
    const av = at(a.line) ? m(a.line) / at(a.line) : null;
    const bv = at(b.line) ? m(b.line) / at(b.line) : null;
    return { label, a: `${pct1(av)} (${m(a.line)}-${at(a.line)})`, b: `${pct1(bv)} (${m(b.line)}-${at(b.line)})`, av, bv };
  };
  return [
    { label: 'Score', a: `${a.score}–${a.opp}`, b: `${b.score}–${b.opp}`, av: a.score - a.opp, bv: b.score - b.opp },
    n('Points', (l) => points(l)),
    p('FG%', fgm, fga), p('3P%', (l) => l.fg3m, (l) => l.fg3a), p('FT%', (l) => l.ftm, (l) => l.fta),
    n('Rebounds', reb), n('Off. rebounds', (l) => l.oreb), n('Assists', (l) => l.ast), n('Steals', (l) => l.stl),
    n('Blocks', (l) => l.blk), n('Turnovers', (l) => l.tov, true), n('Fouls', (l) => l.pf, true),
  ];
}

/** Season scoring by period. Averages use the number of games that had that period (sample size shown). */
export function PeriodTable({ season, periods: regulation }: { season: TeamSeason; periods: number }) {
  if (!season.periods.length) return <p className="muted" style={{ margin: 0 }}>No completed games yet.</p>;
  const label = (p: number) => (p <= regulation ? (regulation === 2 ? `H${p}` : `Q${p}`) : `OT${p - regulation > 1 ? p - regulation : ''}`);
  return (
    <div className="table-wrap">
      <table className="box" data-testid="period-table">
        <thead><tr><th>Period</th><th>Scored / g</th><th>Allowed / g</th><th>Margin / g</th><th>Games</th></tr></thead>
        <tbody>{season.periods.map((p) => {
          const m = (p.us - p.opp) / p.games;
          return (
            <tr key={p.period}><td>{label(p.period)}</td><td>{fmt1(p.us / p.games)}</td><td>{fmt1(p.opp / p.games)}</td>
              <td>{m > 0 ? '+' : ''}{fmt1(m)}</td><td>{p.games}</td></tr>
          );
        })}</tbody>
      </table>
      <p className="subtle">Points by period come from recorded shots; manual score corrections are not assigned to a period.</p>
    </div>
  );
}

/** Turnovers by type (team) and by player. Each turnover counts once for the player and once for the team. */
export function TurnoverReport({ season, names }: { season: TeamSeason; names: (id: string) => PlayerInfo | undefined }) {
  const t = season.team.totals;
  if (!t.tov) return <p className="muted" style={{ margin: 0 }}>No turnovers recorded.</p>;
  const types = TURNOVER_TYPES.filter((k) => t.tovByType[k] > 0).sort((a, b) => t.tovByType[b] - t.tovByType[a]);
  const byPlayer = [...season.players].filter((p) => p.totals.tov > 0).sort((a, b) => b.totals.tov - a.totals.tov);
  return (
    <div className="grid grid-2" style={{ gap: 12 }}>
      <div className="table-wrap">
        <table className="box" data-testid="turnover-types">
          <thead><tr><th>Type</th><th>Count</th><th>Share</th></tr></thead>
          <tbody>
            {types.map((k) => <tr key={k}><td>{TURNOVER_LABELS[k]}</td><td>{t.tovByType[k]}</td><td>{((t.tovByType[k] / t.tov) * 100).toFixed(0)}%</td></tr>)}
            <tr className="total"><td>Total</td><td>{t.tov}</td><td>{fmt1(season.team.perGame.tov)} / g</td></tr>
          </tbody>
        </table>
      </div>
      <div className="table-wrap">
        <table className="box">
          <thead><tr><th>Player</th><th>TO</th><th>Per game</th></tr></thead>
          <tbody>
            {byPlayer.map((p) => {
              const n = names(p.playerId);
              return <tr key={p.playerId}><td>{n ? `#${n.jerseyNumber} ${n.firstName} ${n.lastName}` : 'Unknown player'}</td><td>{p.totals.tov}</td><td>{fmt1(p.perGame.tov)}</td></tr>;
            })}
            {season.unattributed.tov > 0 && <tr className="dim"><td>Team (unattributed)</td><td>{season.unattributed.tov}</td><td>—</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function TeamTiles({ season }: { season: TeamSeason }) {
  const { record: r, team } = season;
  const n = season.games.length;
  const t = team.totals;
  const tiles: [string, string, string][] = [
    ['Record', `${r.w}–${r.l}${r.t ? `–${r.t}` : ''}`, `${n} game${n === 1 ? '' : 's'}`],
    ['Win %', season.winPct == null ? '—' : `${(season.winPct * 100).toFixed(0)}%`, n ? `${n}-game sample` : 'No completed games'],
    ['Points / game', fmt1(season.ppg), season.oppPpg == null ? '—' : `Allowing ${fmt1(season.oppPpg)}`],
    ['Rebounds / game', fmt1(n ? team.perGame.reb : null), `${t.oreb} off · ${t.dreb} def`],
    ['Assists / game', fmt1(n ? team.perGame.ast : null), `${t.ast} total`],
    ['Turnovers / game', fmt1(n ? team.perGame.tov : null), `${t.tov} total`],
    ['Steals / game', fmt1(n ? team.perGame.stl : null), `${t.stl} total`],
    ['Blocks / game', fmt1(n ? team.perGame.blk : null), `${t.blk} total`],
    ['FG%', pct1(team.fgPct), `${fgm(t)}-${fga(t)}`],
    ['3P%', pct1(team.fg3Pct), `${t.fg3m}-${t.fg3a}`],
    ['FT%', pct1(team.ftPct), `${t.ftm}-${t.fta}`],
  ];
  return (
    <div className="grid grid-stats" data-testid="team-tiles">
      {tiles.map(([l, v, h]) => <div key={l} className="stat-tile"><div className="label">{l}</div><div className="value">{v}</div><div className="hint">{h}</div></div>)}
    </div>
  );
}

export const gameLabel = (g: { scheduledAt: string; opponent: string; homeAway: string }) => `${shortDate(g.scheduledAt)} ${g.homeAway === 'away' ? '@' : 'vs'} ${g.opponent}`;
