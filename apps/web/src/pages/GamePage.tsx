import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { formatMinutes, NOTE_CATEGORY_LABELS, periodLabel, formatClock, boxScoreCsv } from '@hoopiq/shared';
import { useLocalGame, useLiveState } from '../lib/useGame.ts';
import { setMinutesOverride, editGameMeta } from '../lib/gameStore.ts';
import { localGameStats, nameLookup, downloadCsv, fileSafe } from '../lib/stats.ts';
import { NoteModal } from '../components/Notes.tsx';
import { usePlayerOptions, useGameOptions } from './NotesPage.tsx';
import type { LocalGame } from '../lib/db.ts';
import { db } from '../lib/db.ts';
import { api, errorMessage } from '../lib/api.ts';
import { useTeam } from '../lib/session.tsx';
import { useToast } from '../lib/toast.tsx';
import { BoxScoreTable, PeriodScores, TurnoverBreakdown } from '../components/BoxScore.tsx';
import { Modal, ConfirmModal } from '../components/Modal.tsx';
import { Icon } from '../components/Icon.tsx';
import { SyncStatus } from '../components/SyncStatus.tsx';

export function GamePage() {
  const { id = '' } = useParams();
  const { team } = useTeam();
  const data = useLocalGame(id);
  const navigate = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const [minutesFor, setMinutesFor] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'edit' | 'delete' | null>(null);
  const [modal, setModal] = useState<'details' | 'note' | null>(null);
  const playerOptions = usePlayerOptions(team?.id);
  const gameOptions = useGameOptions(team?.id);
  const live = useLiveState(data.game, data.events, Date.now());

  if (data.loading) return <div className="page"><p className="muted">Loading…</p></div>;
  if (!data.game || !live) return <div className="page"><div className="card empty"><h3>{data.notFound ? 'Game not found' : 'Game unavailable'}</h3><p>{data.error}</p><Link className="btn btn-primary" to="/games">Back to games</Link></div></div>;
  const g = data.game;
  const canEdit = team?.role !== 'viewer';
  const r = g.status === 'final' ? (live.box.ourScore > live.box.oppScore ? 'W' : live.box.ourScore < live.box.oppScore ? 'L' : 'T') : null;
  const editingPlayer = minutesFor ? g.roster.find((x) => x.playerId === minutesFor) : null;

  return (
    <div className="page">
      <Link to="/games" className="subtle" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginBottom: 16 }}><Icon name="back" size={16} />Games</Link>
      <div className="card" style={{ marginBottom: 16, display: 'flex', alignItems: 'center', gap: 20, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <div className="eyebrow subtle">{new Date(g.scheduledAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}{g.location ? ` · ${g.location}` : ''}</div>
          <h1>{g.homeAway === 'away' ? '@ ' : 'vs '}{g.opponent}</h1>
          <div style={{ marginTop: 6, display: 'flex', gap: 8, alignItems: 'center' }}>
            {g.status === 'final' ? <span className="badge">Final</span> : g.status === 'live' ? <span className="badge badge-live">LIVE · {periodLabel(g.settings, g.clock.period)}</span> : <span className="badge">Not started</span>}
            <SyncStatus compact />
          </div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div className="game-score" style={{ fontSize: 40 }} data-testid="final-score">{live.box.ourScore}–{live.box.oppScore}</div>
          {r && <div className={`result-${r.toLowerCase()}`}>{r === 'W' ? 'Win' : r === 'L' ? 'Loss' : 'Tie'}</div>}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }} className="no-print">
          {g.status === 'final' && (
            <>
              <Link className="btn btn-ghost" to={`/reports/game/${g.id}`}><Icon name="report" />Report</Link>
              <button className="btn btn-ghost" onClick={() => downloadCsv(`${fileSafe(`${g.scheduledAt.slice(0, 10)} ${g.opponent}`)}-box-score.csv`, boxScoreCsv(localGameStats(g, data.events), nameLookup(g.roster)))}><Icon name="download" />CSV</button>
            </>
          )}
          {canEdit && <button className="btn btn-ghost" onClick={() => setModal('details')}><Icon name="edit" />Details</button>}
        </div>
        {canEdit && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {g.status === 'final'
              ? <button className="btn btn-ghost" onClick={() => setConfirm('edit')}><Icon name="edit" />Correct stats</button>
              : <Link className="btn btn-primary" to={`/games/${g.id}/live`}>Open tracker</Link>}
            <button className="btn btn-danger icon-btn" aria-label="Delete game" onClick={() => setConfirm('delete')}><Icon name="trash" /></button>
          </div>
        )}
      </div>

      <section className="card" style={{ marginBottom: 16 }}>
        <div className="card-head"><h2>Scoring by period</h2></div>
        <PeriodScores box={live.box} settings={g.settings} opponent={g.opponent} teamName={team?.name ?? 'Us'} />
      </section>
      <section className="card" style={{ marginBottom: 16 }}>
        <div className="card-head"><h2>Box score</h2>{canEdit && <span className="subtle">Tap a player's minutes to correct them</span>}</div>
        <BoxScoreTable roster={g.roster} box={live.box} minutes={live.minutes.minutesMs} onEditMinutes={canEdit ? setMinutesFor : undefined} />
        {live.minutes.warnings.length > 0 && <p className="subtle">Some substitutions were incomplete, so minutes for those players may be understated. Correct them by tapping the minutes.</p>}
      </section>
      <div className="grid grid-2">
        <section className="card"><div className="card-head"><h2>Turnovers</h2><span className="subtle">{live.box.team.tov} total · {live.box.unattributed.tov} team</span></div><TurnoverBreakdown line={live.box.team} /></section>
        <section className="card">
          <div className="card-head"><h2>Notes</h2>{canEdit && <button className="btn btn-ghost btn-sm" onClick={() => setModal('note')}><Icon name="plus" size={16} />Add note</button>}</div>
          {data.notes.length === 0 ? <p className="muted" style={{ margin: 0 }}>No notes for this game.</p> : (
            <div className="list">{data.notes.map((n) => (
              <div key={n.id} className="list-row" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
                <div className="subtle">{n.period ? `${periodLabel(g.settings, n.period)} ${formatClock(n.clockMs ?? 0)} · ` : ''}{NOTE_CATEGORY_LABELS[n.category]}</div>
                <div>{n.body}</div>
              </div>
            ))}</div>
          )}
        </section>
      </div>

      {modal === 'details' && <GameDetailsModal game={g} onClose={() => setModal(null)} onSaved={() => { setModal(null); toast('Game details saved'); }} />}
      {modal === 'note' && team && <NoteModal teamId={team.id} players={playerOptions} games={gameOptions} defaults={{ gameId: g.id }} onClose={() => setModal(null)} />}
      {editingPlayer && (
        <MinutesModal name={`#${editingPlayer.jerseyNumber} ${editingPlayer.firstName} ${editingPlayer.lastName}`}
          derived={live.minutes.minutesMs.get(editingPlayer.playerId) ?? 0} overridden={editingPlayer.minutesOverrideMs != null}
          onSave={async (ms) => { await setMinutesOverride(g.id, editingPlayer.playerId, ms); setMinutesFor(null); toast('Minutes updated'); }}
          onClose={() => setMinutesFor(null)} />
      )}
      {confirm === 'edit' && (
        <ConfirmModal title="Correct a final game?" confirmLabel="Open tracker" onClose={() => setConfirm(null)} onConfirm={() => navigate(`/games/${g.id}/live`)}
          body="The game stays final. Each change you make is recorded as a correction in the game's history, and season statistics update to match." />
      )}
      {confirm === 'delete' && (
        <ConfirmModal title="Delete this game?" danger confirmLabel="Delete game" onClose={() => setConfirm(null)}
          body="This permanently deletes the game, its box score, and its play-by-play. Players' season statistics will no longer include it. This can't be undone."
          onConfirm={async () => {
            try {
              const pending = await db.outbox.where('gameId').equals(g.id).count();
              if (pending === 0 || !(await db.outbox.where('gameId').equals(g.id).filter((o) => o.op.kind === 'game.create').count())) {
                await api(`/games/${g.id}`, { method: 'DELETE', body: { confirm: true } });
              }
              await db.transaction('rw', db.games, db.events, db.notes, db.outbox, async () => {
                await db.outbox.where('gameId').equals(g.id).delete();
                await db.events.where('gameId').equals(g.id).delete();
                await db.notes.where('gameId').equals(g.id).delete();
                await db.games.delete(g.id);
              });
              qc.invalidateQueries({ queryKey: ['games'] });
              toast('Game deleted');
              navigate('/games');
            } catch (e) { toast(errorMessage(e), 'error'); setConfirm(null); }
          }} />
      )}
    </div>
  );
}

function MinutesModal({ name, derived, overridden, onSave, onClose }: { name: string; derived: number; overridden: boolean; onSave: (ms: number | null) => void; onClose: () => void }) {
  const [min, setMin] = useState(String(Math.floor(derived / 60000)));
  const [sec, setSec] = useState(String(Math.round((derived % 60000) / 1000)).padStart(2, '0'));
  return (
    <Modal title={`Minutes · ${name}`} onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>Currently {formatMinutes(derived)}{overridden ? ' (manually set)' : ' (from substitutions)'}.</p>
      <div className="form-grid">
        <div className="field"><label htmlFor="m-min">Minutes</label><input id="m-min" className="input" inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value.replace(/\D/g, ''))} /></div>
        <div className="field"><label htmlFor="m-sec">Seconds</label><input id="m-sec" className="input" inputMode="numeric" value={sec} onChange={(e) => setSec(e.target.value.replace(/\D/g, ''))} /></div>
      </div>
      <div className="modal-actions">
        {overridden && <button className="btn btn-ghost" onClick={() => onSave(null)}>Use substitution minutes</button>}
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" onClick={() => onSave((Number(min || 0) * 60 + Math.min(59, Number(sec || 0))) * 1000)}>Save</button>
      </div>
    </Modal>
  );
}

const toLocalInput = (iso: string) => {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

/** Edit opponent / date / location / home-away. Works offline; conflicts with another device's edit are reported, never overwritten. */
function GameDetailsModal({ game, onClose, onSaved }: { game: LocalGame; onClose: () => void; onSaved: () => void }) {
  const [opponent, setOpponent] = useState(game.opponent);
  const [when, setWhen] = useState(toLocalInput(game.scheduledAt));
  const [location, setLocation] = useState(game.location ?? '');
  const [homeAway, setHomeAway] = useState(game.homeAway);
  const [error, setError] = useState('');
  return (
    <Modal title="Game details" onClose={onClose}>
      <form style={{ display: 'grid', gap: 12 }} onSubmit={async (e) => {
        e.preventDefault();
        if (!opponent.trim()) { setError('Opponent is required.'); return; }
        if (!when || Number.isNaN(new Date(when).getTime())) { setError('Enter a valid date and time.'); return; }
        await editGameMeta(game.id, { opponent: opponent.trim(), scheduledAt: new Date(when).toISOString(), location: location.trim() || null, homeAway });
        onSaved();
      }}>
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        <div className="form-grid">
          <div className="field full"><label htmlFor="gd-opp">Opponent</label><input id="gd-opp" className="input" value={opponent} onChange={(e) => setOpponent(e.target.value)} maxLength={80} /></div>
          <div className="field"><label htmlFor="gd-when">Date & time</label><input id="gd-when" type="datetime-local" className="input" value={when} onChange={(e) => setWhen(e.target.value)} /></div>
          <div className="field"><label htmlFor="gd-ha">Home / away</label>
            <select id="gd-ha" className="input" value={homeAway} onChange={(e) => setHomeAway(e.target.value as typeof homeAway)}>
              <option value="home">Home</option><option value="away">Away</option><option value="neutral">Neutral</option>
            </select>
          </div>
          <div className="field full"><label htmlFor="gd-loc">Location</label><input id="gd-loc" className="input" value={location} onChange={(e) => setLocation(e.target.value)} maxLength={120} /></div>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary">Save details</button>
        </div>
      </form>
    </Modal>
  );
}
