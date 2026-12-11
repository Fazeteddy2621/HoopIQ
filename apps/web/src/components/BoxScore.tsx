import {
  points, reb, fgm, fga, formatPct, fgPct, fg3Pct, ftPct, formatMinutes, emptyLine, periodLabel,
  TURNOVER_TYPES, TURNOVER_LABELS, type BoxScore, type StatLine, type GameSettings,
} from '@hoopiq/shared';
import type { LocalRosterEntry } from '../lib/db.ts';

function Row({ label, line, min, dim, total, onMin }: { label: React.ReactNode; line: StatLine; min?: string; dim?: boolean; total?: boolean; onMin?: () => void }) {
  return (
    <tr className={total ? 'total' : dim ? 'dim' : undefined}>
      <td>{label}</td>
      <td>{onMin ? <button className="cell" onClick={onMin} title="Correct minutes">{min ?? '—'}</button> : min ?? ''}</td>
      <td><b>{points(line)}</b></td>
      <td>{fgm(line)}-{fga(line)}</td>
      <td>{formatPct(fgPct(line), 0)}</td>
      <td>{line.fg3m}-{line.fg3a}</td>
      <td>{formatPct(fg3Pct(line), 0)}</td>
      <td>{line.ftm}-{line.fta}</td>
      <td>{formatPct(ftPct(line), 0)}</td>
      <td>{line.oreb}</td><td>{line.dreb}</td><td>{reb(line)}</td>
      <td>{line.ast}</td><td>{line.stl}</td><td>{line.blk}</td><td>{line.tov}</td><td>{line.pf}</td>
    </tr>
  );
}

/** Full box score. Shooting percentages derive from makes/attempts; "—" when there are no attempts. */
export function BoxScoreTable({ roster, box, minutes, onEditMinutes }: {
  roster: LocalRosterEntry[]; box: BoxScore; minutes: Map<string, number>; onEditMinutes?: (playerId: string) => void;
}) {
  const sorted = [...roster].sort((a, b) => Number(b.starter) - Number(a.starter) || Number(a.jerseyNumber) - Number(b.jerseyNumber));
  const hasUnattributed = Object.entries(box.unattributed).some(([k, v]) => k !== 'tovByType' && (v as number) > 0);
  return (
    <div className="table-wrap">
      <table className="box">
        <thead>
          <tr><th>Player</th><th>MIN</th><th>PTS</th><th>FG</th><th>FG%</th><th>3PT</th><th>3P%</th><th>FT</th><th>FT%</th>
            <th>OREB</th><th>DREB</th><th>REB</th><th>AST</th><th>STL</th><th>BLK</th><th>TO</th><th>PF</th></tr>
        </thead>
        <tbody>
          {sorted.map((r) => {
            const ms = minutes.get(r.playerId);
            return (
              <Row key={r.playerId}
                label={<span>#{r.jerseyNumber} {r.firstName} {r.lastName}{r.starter ? <span className="subtle"> · S</span> : null}{r.minutesOverrideMs != null ? <span className="subtle"> · min edited</span> : null}</span>}
                line={box.players.get(r.playerId) ?? emptyLine()}
                min={ms != null ? formatMinutes(ms) : '0:00'}
                onMin={onEditMinutes ? () => onEditMinutes(r.playerId) : undefined} />
            );
          })}
          {hasUnattributed && <Row label={<span>Team <span className="subtle">(unattributed)</span></span>} line={box.unattributed} dim />}
          <Row label="Totals" line={box.team} total />
        </tbody>
      </table>
    </div>
  );
}

export function PeriodScores({ box, settings, opponent, teamName }: { box: BoxScore; settings: Pick<GameSettings, 'periods'>; opponent: string; teamName: string }) {
  const periods = Math.max(settings.periods, ...box.byPeriod.keys(), ...box.oppByPeriod.keys());
  const list = Array.from({ length: periods }, (_, i) => i + 1);
  return (
    <div className="table-wrap">
      <table className="box">
        <thead><tr><th>Team</th>{list.map((p) => <th key={p}>{periodLabel(settings, p)}</th>)}<th>Final</th></tr></thead>
        <tbody>
          <tr><td>{teamName}</td>{list.map((p) => <td key={p}>{points(box.byPeriod.get(p) ?? emptyLine())}</td>)}<td><b>{box.ourScore}</b></td></tr>
          <tr><td>{opponent}</td>{list.map((p) => <td key={p}>{box.oppByPeriod.get(p) ?? 0}</td>)}<td><b>{box.oppScore}</b></td></tr>
        </tbody>
      </table>
      {box.usAdjust !== 0 && <p className="subtle">Includes a manual score correction of {box.usAdjust > 0 ? '+' : ''}{box.usAdjust} for {teamName} (not attributed to a period or player).</p>}
    </div>
  );
}

export function TurnoverBreakdown({ line }: { line: StatLine }) {
  const types = TURNOVER_TYPES.filter((t) => line.tovByType[t] > 0);
  if (!types.length) return <p className="muted" style={{ margin: 0 }}>No turnovers.</p>;
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      {types.map((t) => <span key={t} className="badge">{TURNOVER_LABELS[t]} · {line.tovByType[t]}</span>)}
    </div>
  );
}
