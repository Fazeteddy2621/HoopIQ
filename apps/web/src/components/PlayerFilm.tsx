import { useState } from 'react';
import { Link } from 'react-router';
import { TURNOVER_LABELS } from '@hoopiq/shared';
import type { Player } from '../lib/types.ts';
import { useTeam } from '../lib/session.tsx';
import { useAiStatus, useFilm, useReports, EVENT_NAME, type FilmMoment } from '../lib/ai.ts';
import { errorMessage } from '../lib/api.ts';
import { ReportCard, ReportForm } from '../pages/AssistantPage.tsx';

const pct = (m: number, a: number) => (a ? `${((m / a) * 100).toFixed(1)}%` : '—');

function Moments({ plays, empty }: { plays: FilmMoment[]; empty: string }) {
  const [all, setAll] = useState(false);
  if (!plays.length) return <p className="subtle" style={{ margin: 0 }}>{empty}</p>;
  const shown = all ? plays : plays.slice(0, 8);
  return (
    <>
      <ul className="film-list">
        {shown.map((m) => (
          <li key={m.eventId}>
            <span>{EVENT_NAME[m.type] ?? m.type}{m.turnoverType ? ` · ${TURNOVER_LABELS[m.turnoverType]}` : ''}</span>
            <span className="subtle num">vs {m.opponent} · P{m.period} {m.clock}</span>
            {m.link ? <Link to={m.link} className="film-watch">Watch</Link> : <span className="subtle">No video</span>}
          </li>
        ))}
      </ul>
      {plays.length > 8 && <button className="link-btn" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${plays.length}`}</button>}
    </>
  );
}

/** Film breakdown from official (confirmed) statistics, with links to each moment that has video. Works without AI. */
export function PlayerFilmSection({ player }: { player: Player }) {
  const q = useFilm(player.id);
  const f = q.data;
  return (
    <section className="card" data-testid="film-breakdown">
      <div className="card-head"><h2>Film breakdown</h2>{f && <span className="subtle">{f.playsWithVideo} of {f.totalPlays} plays have video</span>}</div>
      {q.isPending && <p className="muted">Loading…</p>}
      {q.error && <div className="alert alert-error" role="alert">{errorMessage(q.error)}</div>}
      {f && (
        <>
          <p className="subtle" style={{ marginTop: 0 }}>{f.basis}</p>
          <div className="film-grid">
            <div>
              <h3>Offense</h3>
              <p className="num" style={{ margin: '0 0 8px' }}>
                2PT {f.offense.shooting.twoPoint.made}-{f.offense.shooting.twoPoint.attempts} ({pct(f.offense.shooting.twoPoint.made, f.offense.shooting.twoPoint.attempts)}) ·
                3PT {f.offense.shooting.threePoint.made}-{f.offense.shooting.threePoint.attempts} ({pct(f.offense.shooting.threePoint.made, f.offense.shooting.threePoint.attempts)}) ·
                FT {f.offense.shooting.freeThrows.made}-{f.offense.shooting.freeThrows.attempts} ({pct(f.offense.shooting.freeThrows.made, f.offense.shooting.freeThrows.attempts)}) ·
                {' '}{f.offense.assists} AST · {f.offense.offensiveRebounds} OREB
              </p>
              <Moments plays={f.offense.plays} empty="No offensive plays recorded." />
            </div>
            <div>
              <h3>Defense</h3>
              <p className="num" style={{ margin: '0 0 8px' }}>{f.defense.steals} STL · {f.defense.blocks} BLK · {f.defense.defensiveRebounds} DREB · {f.defense.fouls} PF</p>
              <Moments plays={f.defense.plays} empty="No defensive plays recorded." />
            </div>
            <div>
              <h3>Turnovers</h3>
              <p className="num" style={{ margin: '0 0 8px' }}>{f.turnovers.total} total</p>
              <Moments plays={f.turnovers.plays} empty="No turnovers recorded." />
            </div>
          </div>
        </>
      )}
    </section>
  );
}

export function PlayerAiReportsSection({ player, canEdit }: { player: Player; canEdit: boolean }) {
  const { team } = useTeam();
  const status = useAiStatus().data;
  const reports = useReports(team?.id);
  const [open, setOpen] = useState<string | null>(null);
  const mine = (reports.data ?? []).filter((r) => r.playerId === player.id);
  if (!team) return null;
  return (
    <section className="card" data-testid="player-ai-reports">
      <div className="card-head"><h2>AI reports</h2></div>
      {status && !status.configured && <p className="subtle" style={{ marginTop: 0 }}>AI reports are unavailable on this server. {status.reason}</p>}
      {canEdit && status?.configured && <ReportForm teamId={team.id} configured fixedPlayerId={player.id} onCreated={(r) => setOpen(r.id)} />}
      {mine.length === 0 && status?.configured && <p className="subtle">No reports for {player.firstName} yet.</p>}
      <div style={{ display: 'grid', gap: 10, marginTop: mine.length ? 12 : 0 }}>
        {mine.map((r) => <ReportCard key={r.id} r={r} open={open === r.id} onToggle={() => setOpen(open === r.id ? null : r.id)} />)}
      </div>
    </section>
  );
}
