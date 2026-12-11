import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  points, reb, fgm, fga, formatClock, formatMinutes, periodLabel, periodConfig, startClock, stopClock, setClock, nextPeriod,
  remainingMs, isHalftimeAfter, TURNOVER_TYPES, TURNOVER_LABELS, NOTE_CATEGORIES, NOTE_CATEGORY_LABELS, emptyLine,
  type GameEvent, type GameEventType, type TurnoverType,
} from '@hoopiq/shared';
import { useLocalGame, useLiveState, useNow } from '../lib/useGame.ts';
import { recordEvents, voidEvent, correctEvent, saveGameState, addRosterPlayer, addNote, type RecordInput } from '../lib/gameStore.ts';
import { db, type LocalGame, type LocalRosterEntry } from '../lib/db.ts';
import { cachedGet } from '../lib/api.ts';
import type { Player } from '../lib/types.ts';
import { useTeam } from '../lib/session.tsx';
import { useToast } from '../lib/toast.tsx';
import { Modal, ConfirmModal } from '../components/Modal.tsx';
import { Icon } from '../components/Icon.tsx';
import { SyncStatus } from '../components/SyncStatus.tsx';
import { BoxScoreTable } from '../components/BoxScore.tsx';

const TEAM = 'team' as const;
type Selection = string | typeof TEAM;

export const EVENT_LABEL: Record<GameEventType, string> = {
  FG2_MADE: '2PT made', FG2_MISS: '2PT miss', FG3_MADE: '3PT made', FG3_MISS: '3PT miss', FT_MADE: 'FT made', FT_MISS: 'FT miss',
  OREB: 'Off. rebound', DREB: 'Def. rebound', AST: 'Assist', STL: 'Steal', BLK: 'Block', TOV: 'Turnover', PF: 'Foul',
  OPP_SCORE: 'Opponent scored', SCORE_ADJUST: 'Score correction', SUB_IN: 'Checked in', SUB_OUT: 'Checked out',
  PERIOD_START: 'Period start', PERIOD_END: 'Period end',
};
const STAT_TYPES: GameEventType[] = ['FG2_MADE', 'FG2_MISS', 'FG3_MADE', 'FG3_MISS', 'FT_MADE', 'FT_MISS', 'OREB', 'DREB', 'AST', 'STL', 'BLK', 'TOV', 'PF'];

function isStarterEntry(e: GameEvent, game: LocalGame) {
  return e.type === 'SUB_IN' && e.period === 1 && e.source === 'manual' && e.clockMs === periodConfig(game.settings).periodLengthMs;
}

export function LiveGamePage() {
  const { id = '' } = useParams();
  const data = useLocalGame(id);
  if (data.loading) return <div className="boot">Loading game…</div>;
  if (!data.game) {
    return (
      <div className="page">
        <div className="card empty">
          <h3>{data.notFound ? 'Game not found' : 'This game is not available on this device'}</h3>
          <p>{data.error ?? 'It may have been deleted.'}</p>
          <Link className="btn btn-primary" to="/games">Back to games</Link>
        </div>
      </div>
    );
  }
  return <Tracker game={data.game} events={data.events} />;
}

function Tracker({ game, events }: { game: LocalGame; events: GameEvent[] }) {
  const navigate = useNavigate();
  const toast = useToast();
  const { team } = useTeam();
  const now = useNow(game.clock.running);
  const live = useLiveState(game, events, now)!;
  const cfg = periodConfig(game.settings);
  const [selected, setSelected] = useState<Selection | null>(null);
  const [modal, setModal] = useState<null | 'subs' | 'clock' | 'score' | 'end' | 'tov' | 'period'>(null);
  const [editing, setEditing] = useState<GameEvent | null>(null);
  const [tab, setTab] = useState<'plays' | 'box' | 'notes'>('plays');
  const [flash, setFlash] = useState(0);

  const rosterById = useMemo(() => new Map(game.roster.map((r) => [r.playerId, r])), [game.roster]);
  const onCourt = game.roster.filter((r) => live.minutes.onCourt.has(r.playerId)).sort((a, b) => Number(a.jerseyNumber) - Number(b.jerseyNumber));
  const bench = game.roster.filter((r) => !live.minutes.onCourt.has(r.playerId)).sort((a, b) => Number(a.jerseyNumber) - Number(b.jerseyNumber));
  const sel = selected ?? onCourt[0]?.playerId ?? null;
  const selPlayer = sel && sel !== TEAM ? rosterById.get(sel) ?? null : null;
  const selLine = sel === TEAM ? live.box.unattributed : sel ? live.box.players.get(sel) ?? emptyLine() : emptyLine();
  const clockMs = live.clockMs;
  const isFinal = game.status === 'final';
  const regulationOver = game.clock.period >= cfg.periods;

  // Auto-stop at 0:00 so the clock never runs past the end of a period.
  useEffect(() => {
    if (game.clock.running && clockMs <= 0) {
      void saveGameState(game.id, { ...game.clock, running: false, clockMs: 0, anchorAt: Date.now() });
    }
  }, [clockMs, game.clock, game.id]);

  const pos = () => ({ period: game.clock.period, clockMs: remainingMs(game.clock) });

  async function record(type: GameEventType, extra: Partial<RecordInput> = {}) {
    if (!sel) { toast('Select a player first', 'error'); return; }
    await recordEvents(game.id, [{ type, playerId: sel === TEAM ? null : sel, ...pos(), ...extra }]);
    setFlash((f) => f + 1);
  }

  async function toggleClock() {
    if (isFinal) return;
    if (game.clock.running) {
      await saveGameState(game.id, stopClock(game.clock));
    } else {
      if (game.clock.clockMs <= 0) { setModal('period'); return; }
      const starting = game.status === 'scheduled';
      if (starting) await recordEvents(game.id, [{ type: 'PERIOD_START', playerId: null, period: 1, clockMs: game.clock.clockMs }]);
      await saveGameState(game.id, startClock(game.clock), starting ? 'live' : undefined);
    }
  }

  async function goNextPeriod() {
    const stopped = stopClock(game.clock);
    const next = nextPeriod(stopped, cfg);
    await recordEvents(game.id, [
      { type: 'PERIOD_END', playerId: null, period: stopped.period, clockMs: stopped.clockMs },
      { type: 'PERIOD_START', playerId: null, period: next.period, clockMs: next.clockMs },
    ]);
    await saveGameState(game.id, next, game.status === 'scheduled' ? 'live' : undefined);
    setModal(null);
    toast(`${periodLabel(cfg, next.period)} ready. Start the clock when play begins.`);
  }

  async function endGame() {
    const stopped = stopClock(game.clock);
    await recordEvents(game.id, [{ type: 'PERIOD_END', playerId: null, period: stopped.period, clockMs: stopped.clockMs }]);
    await saveGameState(game.id, stopped, 'final');
    navigate(`/games/${game.id}`);
  }

  // Undo: last active action recorded (grouped by timestamp, so a substitution undoes as one).
  const undoable = events.filter((e) => !e.voidedAt && e.type !== 'PERIOD_START' && e.type !== 'PERIOD_END' && !isStarterEntry(e, game));
  const lastAction = undoable[undoable.length - 1];
  async function undo() {
    if (!lastAction) return;
    const group = undoable.filter((e) => e.recordedAt === lastAction.recordedAt);
    for (const e of group) await voidEvent(game.id, e.id, 'undo');
    toast(`Undid: ${group.map((e) => describe(e, rosterById)).join(', ')}`);
  }

  const shot = (made: GameEventType, miss: GameEventType, label: string) => (
    <>
      <button className="act make" onClick={() => record(made)} disabled={!sel}>{label} <small>MADE</small></button>
      <button className="act miss" onClick={() => record(miss)} disabled={!sel}>{label} <small>MISS</small></button>
    </>
  );

  const playerFouls = (pid: string) => live.fouls.get(pid) ?? 0;
  const foulClass = (pid: string) => (live.fouledOut.has(pid) ? 'foul-out' : playerFouls(pid) >= game.settings.foulLimit - 1 ? 'foul-warn' : '');

  const rosterButton = (r: LocalRosterEntry, dim = false) => {
    const line = live.box.players.get(r.playerId) ?? emptyLine();
    return (
      <button key={r.playerId} className="roster-btn" aria-pressed={sel === r.playerId} onClick={() => setSelected(r.playerId)} style={dim ? { opacity: 0.7 } : undefined}
        aria-label={`#${r.jerseyNumber} ${r.firstName} ${r.lastName}`}>
        <div className="avatar">{r.jerseyNumber}</div>
        <div className="nm">{r.firstName} {r.lastName.slice(0, 1)}.</div>
        <div className="meta">
          <div className="pts">{points(line)}</div>
          <div className={foulClass(r.playerId)}>{playerFouls(r.playerId)} PF</div>
        </div>
      </button>
    );
  };

  const plays = [...events].reverse();

  return (
    <div className="tracker">
      <header className="scoreboard">
        <Link to={`/games/${game.id}`} className="btn btn-ghost icon-btn sb-exit" aria-label="Exit tracker"><Icon name="back" /></Link>
        <div className="sb-team us">
          <div style={{ minWidth: 0 }}>
            <div className="sb-name">{team?.name ?? 'Us'}</div>
            <div className="subtle">TF {live.teamFoulsThisPeriod}</div>
          </div>
          <button className="sb-score" onClick={() => setModal('score')} aria-label={`Our score ${live.box.ourScore}. Tap to correct.`} data-testid="our-score">{live.box.ourScore}</button>
        </div>
        <div className="sb-center">
          <div className="sb-period" data-testid="period">{periodLabel(cfg, game.clock.period)}{isFinal ? ' · FINAL' : ''}</div>
          <div className="sb-controls">
            <button className="btn btn-ghost btn-sm icon-btn" onClick={() => setModal('clock')} aria-label="Set clock" disabled={isFinal}><Icon name="edit" size={16} /></button>
            <button className={`sb-clock ${game.clock.running ? 'running' : 'stopped'}`} onClick={toggleClock} aria-label={game.clock.running ? 'Stop clock' : 'Start clock'} data-testid="clock">
              {formatClock(clockMs)}
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => setModal('period')} disabled={isFinal}>{regulationOver && !game.clock.running && clockMs === 0 ? 'End / OT' : 'Next'}</button>
          </div>
        </div>
        <div className="sb-team opp">
          <div className="opp-btns">
            {[1, 2, 3].map((v) => (
              <button key={v} className="btn btn-ghost" onClick={() => recordEvents(game.id, [{ type: 'OPP_SCORE', playerId: null, value: v, ...pos() }])} aria-label={`Opponent +${v}`}>+{v}</button>
            ))}
          </div>
          <div className="sb-opp-main">
            <button className="sb-score" onClick={() => setModal('score')} aria-label={`Opponent score ${live.box.oppScore}. Tap to correct.`} data-testid="opp-score">{live.box.oppScore}</button>
            <div className="sb-name">{game.opponent}</div>
          </div>
        </div>
        <div className="sb-actions">
          <SyncStatus compact />
          {!isFinal && <button className="btn btn-sm btn-danger" onClick={() => setModal('end')}>End game</button>}
        </div>
      </header>

      <div className="tracker-body">
        <aside className="panel roster" aria-label="Players">
          <div className="panel-title">On court · {onCourt.length}
            <button className="btn btn-sm btn-ghost" onClick={() => setModal('subs')}>Subs</button>
          </div>
          <div className="roster-list">
            {onCourt.map((r) => rosterButton(r))}
            <div className="panel-title bench">Bench</div>
            {bench.map((r) => rosterButton(r, true))}
            <button className="roster-btn" aria-pressed={sel === TEAM} onClick={() => setSelected(TEAM)} aria-label="Team (unattributed)">
              <div className="avatar" style={{ fontSize: 11 }}>TEAM</div>
              <div className="nm">Team / unknown</div>
              <div className="meta"><div className="pts">{points(live.box.unattributed)}</div><div>{live.box.unattributed.tov} TO</div></div>
            </button>
          </div>
        </aside>

        <section className="panel center" aria-label="Record statistics">
          {isFinal && <div className="alert alert-info">This game is final. Changes are recorded as corrections and logged in the game's history.</div>}
          <div className={`sel-head ${flash ? 'flash' : ''}`} key={flash}>
            <div className="avatar" style={{ width: 52, height: 52, fontSize: 18 }}>{selPlayer ? selPlayer.jerseyNumber : sel === TEAM ? 'TM' : '–'}</div>
            <div style={{ minWidth: 0 }}>
              <h2 data-testid="selected-name">{selPlayer ? `${selPlayer.firstName} ${selPlayer.lastName}` : sel === TEAM ? 'Team (unattributed)' : 'Select a player'}</h2>
              <div className="sel-line" data-testid="selected-line">
                <span><b>{points(selLine)}</b> PTS</span>
                <span><b>{fgm(selLine)}-{fga(selLine)}</b> FG</span>
                <span><b>{selLine.fg3m}-{selLine.fg3a}</b> 3PT</span>
                <span><b>{selLine.ftm}-{selLine.fta}</b> FT</span>
                <span><b>{reb(selLine)}</b> REB</span>
                <span><b>{selLine.ast}</b> AST</span>
                <span><b>{selLine.stl}</b> STL</span>
                <span><b>{selLine.blk}</b> BLK</span>
                <span><b>{selLine.tov}</b> TO</span>
                <span className={selPlayer ? foulClass(selPlayer.playerId) : ''}><b>{selLine.pf}</b> PF</span>
                {selPlayer && <span><b>{formatMinutes(live.minutes.minutesMs.get(selPlayer.playerId) ?? 0)}</b> MIN</span>}
              </div>
            </div>
          </div>
          {selPlayer && live.fouledOut.has(selPlayer.playerId) && <div className="alert alert-error">Fouled out ({selLine.pf} fouls).</div>}
          {selPlayer && !live.minutes.onCourt.has(selPlayer.playerId) && <div className="subtle">On the bench. Stats still record; use Subs to put them on court.</div>}

          <div className="act-group-label">Scoring</div>
          <div className="actions">
            {shot('FG2_MADE', 'FG2_MISS', '2PT')}
            {shot('FG3_MADE', 'FG3_MISS', '3PT')}
            {shot('FT_MADE', 'FT_MISS', 'FT')}
          </div>
          <div className="act-group-label">Other</div>
          <div className="actions">
            <button className="act" onClick={() => record('OREB')} disabled={!sel}>OREB</button>
            <button className="act" onClick={() => record('DREB')} disabled={!sel}>DREB</button>
            <button className="act" onClick={() => record('AST')} disabled={!sel}>AST</button>
            <button className="act" onClick={() => record('STL')} disabled={!sel}>STL</button>
            <button className="act" onClick={() => record('BLK')} disabled={!sel}>BLK</button>
            <button className="act warn" onClick={() => setModal('tov')} disabled={!sel}>TO</button>
            <button className="act danger span3" onClick={() => record('PF')} disabled={!sel}>FOUL</button>
            <button className="act span3" onClick={undo} disabled={!lastAction} aria-label="Undo last action">
              <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}><Icon name="restore" size={18} />UNDO</span>
              <small>{lastAction ? describe(lastAction, rosterById) : 'Nothing to undo'}</small>
            </button>
          </div>
        </section>

        <aside className="panel side" aria-label="Game log">
          <div className="tabs" role="tablist">
            {(['plays', 'box', 'notes'] as const).map((t) => (
              <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{t === 'plays' ? 'Plays' : t === 'box' ? 'Box' : 'Notes'}</button>
            ))}
          </div>
          {tab === 'plays' && (
            <div data-testid="plays">
              {plays.length === 0 && <p className="muted">No plays yet.</p>}
              {plays.map((e) => e.type === 'PERIOD_START' || e.type === 'PERIOD_END' ? (
                <div key={e.id} className="subtle" style={{ padding: '6px', textAlign: 'center' }}>{e.type === 'PERIOD_START' ? 'Start' : 'End'} of {periodLabel(cfg, e.period)}</div>
              ) : (
                <button key={e.id} className={`play ${e.voidedAt ? 'voided' : ''}`} onClick={() => !e.voidedAt && !isStarterEntry(e, game) && setEditing(e)} disabled={!!e.voidedAt}>
                  <span className="t">{periodLabel(cfg, e.period)} {formatClock(e.clockMs)}</span>
                  <span>{describe(e, rosterById)}</span>
                  {e.correctsEventId && <span className="badge src">corrected</span>}
                </button>
              ))}
            </div>
          )}
          {tab === 'box' && <BoxScoreTable roster={game.roster} box={live.box} minutes={live.minutes.minutesMs} />}
          {tab === 'notes' && <QuickNotes game={game} selected={selPlayer} />}
        </aside>
      </div>

      {modal === 'tov' && (
        <Modal title="Turnover type" onClose={() => setModal(null)}>
          <div className="actions" style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}>
            {TURNOVER_TYPES.map((t) => (
              <button key={t} className="act" style={{ minHeight: 60 }} onClick={async () => { setModal(null); await record('TOV', { turnoverType: t }); }}>{TURNOVER_LABELS[t]}</button>
            ))}
          </div>
        </Modal>
      )}
      {modal === 'subs' && <SubsModal game={game} onCourt={onCourt} bench={bench} minutes={live.minutes.minutesMs} fouledOut={live.fouledOut} pos={pos} onClose={() => setModal(null)} />}
      {modal === 'clock' && <ClockModal game={game} current={clockMs} onClose={() => setModal(null)} />}
      {modal === 'score' && (
        <Modal title="Correct the score" onClose={() => setModal(null)}>
          <p className="muted" style={{ marginTop: 0 }}>Adjusts the scoreboard without changing any player's statistics. Every correction is logged. To fix a player's stat, tap the play in the log instead.</p>
          {(['us', 'opp'] as const).map((side) => (
            <div key={side} className="list-row">
              <div style={{ flex: 1, fontWeight: 600 }}>{side === 'us' ? team?.name ?? 'Us' : game.opponent} <span className="muted">{side === 'us' ? live.box.ourScore : live.box.oppScore}</span></div>
              {[-1, 1].map((d) => (
                <button key={d} className="btn btn-ghost" onClick={() => recordEvents(game.id, [{ type: 'SCORE_ADJUST', playerId: null, team: side, value: d, source: 'manual', ...pos() }])}>{d > 0 ? '+1' : '−1'}</button>
              ))}
            </div>
          ))}
          <div className="modal-actions"><button className="btn btn-primary" onClick={() => setModal(null)}>Done</button></div>
        </Modal>
      )}
      {modal === 'period' && (
        <Modal title={`End of ${periodLabel(cfg, game.clock.period)}`} onClose={() => setModal(null)}>
          <p className="muted" style={{ marginTop: 0 }}>
            {isHalftimeAfter(cfg, game.clock.period) ? 'Halftime next. ' : ''}
            Score {live.box.ourScore}–{live.box.oppScore}. {clockMs > 0 ? `${formatClock(clockMs)} is still on the clock.` : ''}
          </p>
          <div className="modal-actions">
            <button className="btn btn-ghost" onClick={() => setModal(null)}>Cancel</button>
            {regulationOver && <button className="btn btn-danger" onClick={() => setModal('end')}>End game</button>}
            <button className="btn btn-primary" onClick={goNextPeriod}>
              Start {periodLabel(cfg, game.clock.period + 1)}{regulationOver ? ' (overtime)' : ''}
            </button>
          </div>
        </Modal>
      )}
      {modal === 'end' && (
        <ConfirmModal title="End game?" confirmLabel="End game" onClose={() => setModal(null)} onConfirm={endGame}
          body={<>Final score <b>{live.box.ourScore}–{live.box.oppScore}</b>. The box score will be saved as final. You can still correct it later, and every correction is logged.{live.box.ourScore === live.box.oppScore ? ' The score is tied. Use Next to play overtime instead.' : ''}</>} />
      )}
      {editing && <EditEventModal game={game} event={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

export function describe(e: GameEvent, roster: Map<string, LocalRosterEntry>) {
  const p = e.playerId ? roster.get(e.playerId) : null;
  const who = p ? `#${p.jerseyNumber} ${p.firstName}` : 'Team';
  if (e.type === 'OPP_SCORE') return `Opponent +${e.value}`;
  if (e.type === 'SCORE_ADJUST') return `Score correction ${e.team === 'us' ? 'us' : 'opp'} ${(e.value ?? 0) > 0 ? '+' : ''}${e.value}`;
  if (e.type === 'TOV') return `${who} · Turnover (${TURNOVER_LABELS[e.turnoverType ?? 'unknown']})`;
  return `${who} · ${EVENT_LABEL[e.type]}`;
}

function EditEventModal({ game, event, onClose }: { game: LocalGame; event: GameEvent; onClose: () => void }) {
  const toast = useToast();
  const isStat = STAT_TYPES.includes(event.type);
  const [playerId, setPlayerId] = useState<string | null>(event.playerId);
  const [tov, setTov] = useState<TurnoverType>(event.turnoverType ?? 'unknown');
  const changed = playerId !== event.playerId || (event.type === 'TOV' && tov !== (event.turnoverType ?? 'unknown'));
  const roster = [...game.roster].sort((a, b) => Number(a.jerseyNumber) - Number(b.jerseyNumber));
  return (
    <Modal title="Correct play" onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>{EVENT_LABEL[event.type]} · {periodLabel(game.settings, event.period)} {formatClock(event.clockMs)}</p>
      {isStat && (
        <div className="field" style={{ marginBottom: 12 }}>
          <label htmlFor="edit-player">Player</label>
          <select id="edit-player" className="input" value={playerId ?? ''} onChange={(e) => setPlayerId(e.target.value || null)}>
            <option value="">Team (unattributed)</option>
            {roster.map((r) => <option key={r.playerId} value={r.playerId}>#{r.jerseyNumber} {r.firstName} {r.lastName}</option>)}
          </select>
        </div>
      )}
      {event.type === 'TOV' && (
        <div className="field">
          <label htmlFor="edit-tov">Turnover type</label>
          <select id="edit-tov" className="input" value={tov} onChange={(e) => setTov(e.target.value as TurnoverType)}>
            {TURNOVER_TYPES.map((t) => <option key={t} value={t}>{TURNOVER_LABELS[t]}</option>)}
          </select>
        </div>
      )}
      <p className="subtle">Corrections keep the original in the game's history and replace it in the statistics.</p>
      <div className="modal-actions">
        <button className="btn btn-danger" onClick={async () => { await voidEvent(game.id, event.id, 'deleted'); toast('Play removed'); onClose(); }}>Remove play</button>
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        {isStat && (
          <button className="btn btn-primary" disabled={!changed} onClick={async () => {
            await correctEvent(game.id, event, { playerId, turnoverType: event.type === 'TOV' ? tov : undefined });
            toast('Play corrected'); onClose();
          }}>Save correction</button>
        )}
      </div>
    </Modal>
  );
}

function ClockModal({ game, current, onClose }: { game: LocalGame; current: number; onClose: () => void }) {
  const cfg = periodConfig(game.settings);
  const [period, setPeriod] = useState(game.clock.period);
  const [min, setMin] = useState(String(Math.floor(current / 60000)));
  const [sec, setSec] = useState(String(Math.floor((current % 60000) / 1000)).padStart(2, '0'));
  const maxPeriod = Math.max(cfg.periods + 3, game.clock.period);
  return (
    <Modal title="Set clock" onClose={onClose}>
      <div className="form-grid">
        <div className="field full"><label htmlFor="clk-period">Period</label>
          <select id="clk-period" className="input" value={period} onChange={(e) => setPeriod(Number(e.target.value))}>
            {Array.from({ length: maxPeriod }, (_, i) => i + 1).map((p) => <option key={p} value={p}>{periodLabel(cfg, p)}</option>)}
          </select></div>
        <div className="field"><label htmlFor="clk-min">Minutes</label><input id="clk-min" className="input" inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value.replace(/\D/g, ''))} /></div>
        <div className="field"><label htmlFor="clk-sec">Seconds</label><input id="clk-sec" className="input" inputMode="numeric" value={sec} onChange={(e) => setSec(e.target.value.replace(/\D/g, ''))} /></div>
      </div>
      <div className="modal-actions">
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" onClick={async () => {
          const ms = (Number(min || 0) * 60 + Math.min(59, Number(sec || 0))) * 1000;
          await saveGameState(game.id, setClock({ ...game.clock, period }, ms, cfg));
          onClose();
        }}>Set clock</button>
      </div>
    </Modal>
  );
}

const SLOTS: [number, number][] = [[50, 22], [22, 40], [78, 40], [32, 78], [68, 78]];

function SubsModal({ game, onCourt, bench, minutes, fouledOut, pos, onClose }: {
  game: LocalGame; onCourt: LocalRosterEntry[]; bench: LocalRosterEntry[]; minutes: Map<string, number>; fouledOut: Set<string>;
  pos: () => { period: number; clockMs: number }; onClose: () => void;
}) {
  const toast = useToast();
  const [out, setOut] = useState<string | null>(null);
  const { team } = useTeam();
  const teamPlayers = useQuery({
    queryKey: ['players', team?.id, 'exclude'], enabled: !!team,
    queryFn: () => cachedGet<{ players: Player[] }>(`/teams/${team!.id}/players`).then((r) => r.players),
  });
  const notInGame = (teamPlayers.data ?? []).filter((p) => !game.roster.some((r) => r.playerId === p.id));

  async function tapBench(pid: string) {
    if (out) {
      await recordEvents(game.id, [{ type: 'SUB_OUT', playerId: out, ...pos() }, { type: 'SUB_IN', playerId: pid, ...pos() }]);
      setOut(null);
    } else if (onCourt.length < 5) {
      await recordEvents(game.id, [{ type: 'SUB_IN', playerId: pid, ...pos() }]);
    } else {
      toast('Tap the player coming off first');
    }
  }
  const name = (r: LocalRosterEntry) => `${r.firstName} ${r.lastName.slice(0, 1)}.`;

  return (
    <Modal title="Substitutions" onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>Tap a player on the court, then a bench player to swap them. Minutes are calculated from the game clock at each substitution.</p>
      <div className="court-wrap">
        <div className="court" aria-label="Court">
          <svg className="lines" viewBox="0 0 94 60" preserveAspectRatio="none" fill="none" stroke="var(--border-strong)" strokeWidth="0.4">
            <rect x="0.5" y="0.5" width="93" height="59" rx="2" />
            <path d="M31 60 V41 H63 V60" /><circle cx="47" cy="41" r="6" /><path d="M14 60 V52 A33 33 0 0 1 80 52 V60" />
            <circle cx="47" cy="55" r="1.5" />
          </svg>
          {SLOTS.map(([x, y], i) => {
            const r = onCourt[i];
            return r ? (
              <button key={r.playerId} className="court-slot" style={{ left: `${x}%`, top: `${y}%` }} aria-pressed={out === r.playerId}
                onClick={() => setOut(out === r.playerId ? null : r.playerId)} aria-label={`On court #${r.jerseyNumber} ${r.firstName}`}>
                <div className="avatar">{r.jerseyNumber}</div>
                <div className="nm">{name(r)} · {formatMinutes(minutes.get(r.playerId) ?? 0)}</div>
              </button>
            ) : (
              <div key={`empty-${i}`} className="court-slot empty" style={{ left: `${x}%`, top: `${y}%` }}><div className="avatar">+</div><div className="nm">Open</div></div>
            );
          })}
        </div>
        <div>
          <div className="panel-title">Bench</div>
          <div className="bench-list">
            {bench.length === 0 && <p className="muted">Everyone is on the court.</p>}
            {bench.map((r) => (
              <button key={r.playerId} className="roster-btn" onClick={() => tapBench(r.playerId)} aria-label={`Bench #${r.jerseyNumber} ${r.firstName}`}>
                <div className="avatar">{r.jerseyNumber}</div>
                <div className="nm">{name(r)}</div>
                <div className="meta">{formatMinutes(minutes.get(r.playerId) ?? 0)}{fouledOut.has(r.playerId) && <div className="foul-out">Fouled out</div>}</div>
              </button>
            ))}
          </div>
          {out && (
            <button className="btn btn-ghost" style={{ marginTop: 8, width: '100%' }} onClick={async () => {
              await recordEvents(game.id, [{ type: 'SUB_OUT', playerId: out, ...pos() }]); setOut(null);
            }}>Send to bench without replacement</button>
          )}
          {notInGame.length > 0 && (
            <div className="field" style={{ marginTop: 12 }}>
              <label htmlFor="add-to-game">Add a player to this game</label>
              <select id="add-to-game" className="input" value="" onChange={async (e) => {
                const p = notInGame.find((x) => x.id === e.target.value);
                if (!p) return;
                await addRosterPlayer(game.id, { playerId: p.id, starter: false, jerseyNumber: p.jerseyNumber, firstName: p.firstName, lastName: p.lastName, position: p.position, minutesOverrideMs: null });
                toast(`Added #${p.jerseyNumber} ${p.firstName} to the game`);
              }}>
                <option value="">Choose…</option>
                {notInGame.map((p) => <option key={p.id} value={p.id}>#{p.jerseyNumber} {p.firstName} {p.lastName}</option>)}
              </select>
            </div>
          )}
        </div>
      </div>
      {onCourt.length !== 5 && <p className="subtle">{onCourt.length} on court. Lineups don't have to be complete; minutes are tracked for the substitutions you record.</p>}
      <div className="modal-actions"><button className="btn btn-primary" onClick={onClose}>Done</button></div>
    </Modal>
  );
}

function QuickNotes({ game, selected }: { game: LocalGame; selected: LocalRosterEntry | null }) {
  const toast = useToast();
  const [body, setBody] = useState('');
  const [category, setCategory] = useState<(typeof NOTE_CATEGORIES)[number]>('general');
  const [aboutPlayer, setAboutPlayer] = useState(true);
  return (
    <div>
      <form onSubmit={async (e) => {
        e.preventDefault();
        if (!body.trim()) return;
        await addNote({
          teamId: game.teamId, gameId: game.id, playerId: aboutPlayer && selected ? selected.playerId : null, category, body: body.trim(),
          noteDate: new Date().toISOString().slice(0, 10), period: game.clock.period, clockMs: remainingMs(game.clock),
        });
        setBody('');
        toast('Note saved');
      }} style={{ display: 'grid', gap: 8 }}>
        <textarea className="input" placeholder="Quick note…" value={body} onChange={(e) => setBody(e.target.value)} aria-label="Quick note" style={{ minHeight: 70 }} />
        <select className="input" value={category} onChange={(e) => setCategory(e.target.value as typeof category)} aria-label="Note category">
          {NOTE_CATEGORIES.map((c) => <option key={c} value={c}>{NOTE_CATEGORY_LABELS[c]}</option>)}
        </select>
        {selected && (
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14 }}>
            <input type="checkbox" checked={aboutPlayer} onChange={(e) => setAboutPlayer(e.target.checked)} /> About #{selected.jerseyNumber} {selected.firstName}
          </label>
        )}
        <button className="btn btn-primary btn-sm" disabled={!body.trim()}>Save note</button>
      </form>
      <GameNotesList gameId={game.id} roster={game.roster} settings={game.settings} />
    </div>
  );
}

function GameNotesList({ gameId, roster, settings }: { gameId: string; roster: LocalRosterEntry[]; settings: LocalGame['settings'] }) {
  const notes = useLiveQuery(() => db.notes.where('gameId').equals(gameId).reverse().sortBy('createdAt'), [gameId], []);
  return (
    <div className="list" style={{ marginTop: 10 }}>
      {notes.map((n) => {
        const p = n.playerId ? roster.find((r) => r.playerId === n.playerId) : null;
        return (
          <div key={n.id} className="list-row" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
            <div className="subtle">{n.period ? `${periodLabel(settings, n.period)} ${formatClock(n.clockMs ?? 0)} · ` : ''}{NOTE_CATEGORY_LABELS[n.category]}{p ? ` · #${p.jerseyNumber} ${p.firstName}` : ''}</div>
            <div style={{ whiteSpace: 'pre-wrap' }}>{n.body}</div>
          </div>
        );
      })}
    </div>
  );
}
