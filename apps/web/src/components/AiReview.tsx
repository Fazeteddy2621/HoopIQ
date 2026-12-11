import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { TURNOVER_TYPES, TURNOVER_LABELS, type TurnoverType } from '@hoopiq/shared';
import { api, ApiError, errorMessage } from '../lib/api.ts';
import { useToast } from '../lib/toast.tsx';
import { formatTime, type Video, type VideoPeriod } from '../lib/videos.ts';
import {
  useAiStatus, useAnalysis, useAiEvents, useTracks, EVENT_NAME, pctText, money,
  type AiEvent, type AiEventsResponse, type Estimate, type AiRun,
} from '../lib/ai.ts';
import { periodName } from './VideoTimeline.tsx';
import { Modal } from './Modal.tsx';
import { ProgressBar } from './VideoBits.tsx';

const CONFIRMABLE = ['FG2_MADE', 'FG2_MISS', 'FG3_MADE', 'FG3_MISS', 'FT_MADE', 'FT_MISS', 'OREB', 'DREB', 'AST', 'STL', 'BLK', 'TOV', 'PF', 'OPP_SCORE'] as const;
type Filter = 'suggested' | 'confirmed' | 'rejected';
const clockText = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;
const parseClock = (s: string) => {
  const m = /^(\d{1,2}):([0-5]\d)$/.exec(s.trim());
  return m ? (Number(m[1]) * 60 + Number(m[2])) * 1000 : null;
};

/** Seconds of build-up shown before a play when reviewing it. */
const REVIEW_PRE_MS = 4000;

export function AiPanel({ video, gameFinal, periods, now, onSeek, onPlayFrom, canEdit, regulation }: {
  video: Video; gameFinal: boolean; periods: VideoPeriod[]; now: number; onSeek: (ms: number) => void; onPlayFrom: (ms: number) => void;
  canEdit: boolean; regulation: number;
}) {
  const status = useAiStatus().data;
  const analysis = useAnalysis(video.id);
  const running = !!analysis.data?.runs.some((r) => r.status === 'queued' || r.status === 'running');
  const events = useAiEvents(video.id, running);
  const [filter, setFilter] = useState<Filter>('suggested');
  const [reviewing, setReviewing] = useState<AiEvent | null>(null);
  const latest = analysis.data?.runs[0];
  const list = (events.data?.events ?? []).filter((e) => e.status === filter);
  const counts = analysis.data?.counts;
  const name = useMemo(() => new Map((events.data?.roster ?? []).map((r) => [r.playerId, `#${r.jerseyNumber} ${r.firstName} ${r.lastName}`])), [events.data]);

  return (
    <div style={{ display: 'grid', gap: 14 }} data-testid="ai-panel">
      {status && !status.configured && (
        <div className="alert alert-info" role="status" data-testid="ai-unavailable">
          <strong>AI analysis is unavailable on this server.</strong> {status.reason} Nothing has been analysed automatically. You can still mark quarters, clips and notes by hand.
        </div>
      )}
      {latest && <RunCard run={latest} canEdit={canEdit} />}
      {canEdit && status?.configured && !running && <StartAnalysis video={video} periods={periods} regulation={regulation} last={latest} />}

      {(events.data?.events.length ?? 0) > 0 && (
        <section aria-labelledby="review-h" style={{ display: 'grid', gap: 10 }}>
          <h3 id="review-h" style={{ margin: 0 }}>Review AI suggestions</h3>
          <p className="subtle" style={{ margin: 0 }}>
            Suggestions never count in statistics. Only what you confirm goes into the official box score{events.data?.game ? '' : ' — link this video to its game first (Game tab)'}.
          </p>
          <div className="chip-row" role="group" aria-label="Filter suggestions">
            {(['suggested', 'confirmed', 'rejected'] as const).map((f) => (
              <button key={f} className="chip" aria-pressed={filter === f} onClick={() => setFilter(f)}>
                {f === 'suggested' ? 'Needs review' : f === 'confirmed' ? 'Confirmed' : 'Rejected'} <span className="num subtle">{counts?.[f] ?? 0}</span>
              </button>
            ))}
          </div>
          {!list.length && <p className="muted" style={{ margin: 0 }}>{filter === 'suggested' ? 'Nothing left to review.' : 'None.'}</p>}
          <ol className="ai-list" data-testid="ai-events">
            {list.map((e) => (
              <AiEventRow key={e.id} e={e} name={name} regulation={regulation} canEdit={canEdit} hasGame={!!events.data?.game}
                onPlay={() => onPlayFrom(Math.max(0, e.videoMs - REVIEW_PRE_MS))} onReview={() => { onSeek(Math.max(0, e.videoMs - REVIEW_PRE_MS)); setReviewing(e); }} gameFinal={gameFinal} />
            ))}
          </ol>
        </section>
      )}
      {(events.data?.events.length ?? 0) > 0 && <TracksSection videoId={video.id} roster={events.data?.roster ?? []} onSeek={onSeek} canEdit={canEdit} />}
      <ClipMaker video={video} now={now} canEdit={canEdit} />
      {reviewing && events.data && (
        <ConfirmEventModal e={reviewing} data={events.data} gameFinal={gameFinal} onClose={() => setReviewing(null)} onPlay={() => onPlayFrom(Math.max(0, reviewing.videoMs - REVIEW_PRE_MS))} />
      )}
    </div>
  );
}

function RunCard({ run, canEdit }: { run: AiRun; canEdit: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const act = async (what: 'retry' | 'cancel') => {
    setBusy(true);
    try {
      await api(`/ai-runs/${run.id}/${what}`, { method: 'POST' });
      await qc.invalidateQueries({ queryKey: ['ai'] });
    } catch (e) { toast(errorMessage(e), 'error'); }
    setBusy(false);
  };
  const active = run.status === 'queued' || run.status === 'running';
  const label = { queued: 'Waiting for the worker', running: 'Analysing', complete: 'Analysis complete', failed: 'Analysis stopped', cancelled: 'Cancelled' }[run.status];
  return (
    <div className="card card-inset" data-testid="ai-run" aria-live="polite">
      <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <strong>{label}</strong>
        <span className="subtle num">{formatTime(run.startMs)}–{formatTime(run.endMs)} · {run.model}</span>
      </div>
      {active && <ProgressBar value={run.windowsTotal ? run.windowsDone / run.windowsTotal : 0} label="Analysis progress" />}
      <div className="subtle num" style={{ marginTop: 4 }}>
        Analysed up to {formatTime(run.doneMs)} · {run.framesAnalyzed} frames · {run.usage.requests} requests · cost so far {money(run.usage.costUsd)}
      </div>
      {run.error && <div className={`alert ${run.status === 'failed' ? 'alert-error' : 'alert-info'}`} role={run.status === 'failed' ? 'alert' : undefined} style={{ marginTop: 8 }}>{run.error}</div>}
      {canEdit && (
        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
          {active && <button className="btn btn-ghost btn-sm" onClick={() => act('cancel')} disabled={busy}>Cancel analysis</button>}
          {(run.status === 'failed' || run.status === 'cancelled') && run.doneMs < run.endMs && (
            <button className="btn btn-primary btn-sm" onClick={() => act('retry')} disabled={busy}>Retry from {formatTime(run.doneMs)}</button>
          )}
        </div>
      )}
    </div>
  );
}

function StartAnalysis({ video, periods, regulation, last }: { video: Video; periods: VideoPeriod[]; regulation: number; last?: AiRun }) {
  const qc = useQueryClient();
  const toast = useToast();
  const dur = video.durationMs ?? 0;
  const [range, setRange] = useState('all');
  const [our, setOur] = useState(last?.ourJersey ?? '');
  const [opp, setOpp] = useState(last?.oppJersey ?? '');
  const [est, setEst] = useState<Estimate | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const quarter = periods.find((x) => String(x.period) === range);
  const sel = quarter ? { startMs: quarter.startMs, endMs: quarter.endMs ?? dur } : { startMs: 0, endMs: dur };
  useEffect(() => {
    let off = false;
    setEst(null);
    api<Estimate>(`/videos/${video.id}/analysis/estimate?startMs=${sel.startMs}&endMs=${sel.endMs}`).then((r) => { if (!off) setEst(r); }, (e) => { if (!off) setError(errorMessage(e)); });
    return () => { off = true; };
  }, [video.id, sel.startMs, sel.endMs]);
  const tooMuch = !!est && est.costUsd > est.maxRunCostUsd;
  async function start(ev: React.FormEvent) {
    ev.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api<{ queueWarning: string | null }>(`/videos/${video.id}/analysis`, { body: { ...sel, ourJersey: our, oppJersey: opp } });
      if (r.queueWarning) toast(r.queueWarning, 'error');
      await qc.invalidateQueries({ queryKey: ['ai'] });
    } catch (e) { setError(errorMessage(e)); }
    setBusy(false);
  }
  return (
    <form className="card card-inset" onSubmit={start} style={{ display: 'grid', gap: 10 }} aria-labelledby="start-h">
      <h3 id="start-h" style={{ margin: 0 }}>{last ? 'Analyse again' : 'Analyse with AI'}</h3>
      <p className="subtle" style={{ margin: 0 }}>
        Frames are sent to the AI provider to suggest plays and read jersey numbers. Players are identified only by jersey number and your roster — never by face.
      </p>
      <label className="field"><span>Range</span>
        <select className="input" value={quarter ? range : 'all'} onChange={(e) => setRange(e.target.value)}>
          <option value="all">Whole video ({formatTime(dur)})</option>
          {periods.map((p) => <option key={p.period} value={p.period}>{periodName(p.period, regulation)} ({formatTime(p.startMs)}–{formatTime(p.endMs ?? dur)})</option>)}
        </select>
      </label>
      <label className="field"><span>Our jerseys</span><input className="input" required minLength={2} maxLength={80} value={our} onChange={(e) => setOur(e.target.value)} placeholder="e.g. white with red numbers" /></label>
      <label className="field"><span>Opponent jerseys</span><input className="input" required minLength={2} maxLength={80} value={opp} onChange={(e) => setOpp(e.target.value)} placeholder="e.g. navy blue" /></label>
      <div className="subtle num" data-testid="ai-estimate">
        {est ? <>Estimated cost {money(est.costUsd)} ({est.frames} frames, {est.windows} requests). Actual cost is shown as it runs.{tooMuch && ` Above this server's limit of $${est.maxRunCostUsd}: choose a shorter range.`}</> : 'Estimating cost…'}
      </div>
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      <div><button className="btn btn-primary" disabled={busy || !est || tooMuch}>Start analysis</button></div>
    </form>
  );
}

function who(e: AiEvent, name: Map<string, string>) {
  if (e.status === 'confirmed') return e.confirmedPlayerId ? name.get(e.confirmedPlayerId) ?? 'Player' : 'Team';
  if (e.team === 'opp') return 'Opponent';
  if (e.suggestedPlayerId) return `${name.get(e.suggestedPlayerId) ?? `#${e.jerseyNumber}`} (suggested)`;
  return null;
}

function AiEventRow({ e, name, regulation, canEdit, hasGame, onPlay, onReview, gameFinal }: {
  e: AiEvent; name: Map<string, string>; regulation: number; canEdit: boolean; hasGame: boolean; onPlay: () => void; onReview: () => void; gameFinal: boolean;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const person = who(e, name);
  const type = e.confirmedType ?? e.type;
  async function post(path: string, body: object) {
    setBusy(true);
    try {
      await api(`/ai-events/${e.id}/${path}`, { body });
      await qc.invalidateQueries({ queryKey: ['ai'] });
      await qc.invalidateQueries({ queryKey: ['clips'] });
      await qc.invalidateQueries({ queryKey: ['stats'] });
      await qc.invalidateQueries({ queryKey: ['videos', 'timeline'] });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'game_final' && confirm('This game is final. Undo this confirmation and change its official statistics?')) {
        setBusy(false);
        return post(path, { ...body, confirmFinal: true });
      }
      toast(errorMessage(err), 'error');
    }
    setBusy(false);
  }
  return (
    <li className="ai-row" data-testid="ai-event">
      <div className="ai-row-main">
        <button className="time-btn num" onClick={onPlay} aria-label={`Play from ${formatTime(Math.max(0, e.videoMs - REVIEW_PRE_MS))}`}>{formatTime(e.videoMs)}</button>
        <strong>{EVENT_NAME[type] ?? type}{type === 'OPP_SCORE' && e.value ? ` +${e.value}` : ''}{type === 'TOV' && e.turnoverType ? ` · ${TURNOVER_LABELS[e.turnoverType]}` : ''}</strong>
        {e.placement && <span className="subtle num">{periodName(e.placement.period, regulation)}</span>}
        <span className="subtle num" style={{ marginLeft: 'auto' }} title="How sure the AI is that this happened">AI {pctText(e.confidence)}</span>
      </div>
      <div className="ai-row-who">
        {person ? <span>{person}</span> : null}
        {e.status === 'suggested' && e.identity === 'unidentified' && <span className="badge badge-warn">Player not identified</span>}
        {e.status === 'suggested' && e.identity === 'identified' && e.jerseyConfidence !== null && <span className="subtle">jersey read {pctText(e.jerseyConfidence)}</span>}
        {e.status === 'confirmed' && e.corrected && <span className="badge">Corrected</span>}
        {e.status === 'confirmed' && e.matchedExisting && <span className="badge">Matched a tracked play</span>}
      </div>
      <div className="subtle">{e.description}{e.status === 'suggested' && e.identityReason ? ` · ${e.identityReason}` : ''}{e.rejectReason ? ` · Rejected: ${e.rejectReason}` : ''}</div>
      {canEdit && (
        <div className="ai-row-actions">
          {e.status === 'suggested' && (
            <>
              <button className="btn btn-primary btn-sm" onClick={onReview} disabled={!hasGame || busy} title={hasGame ? undefined : 'Link this video to its game first'}>Review & confirm</button>
              <button className="btn btn-ghost btn-sm" onClick={() => post('reject', {})} disabled={busy}>Reject</button>
            </>
          )}
          {e.status !== 'suggested' && (
            <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => post('reopen', { confirmFinal: false })}>
              {e.status === 'confirmed' ? (e.matchedExisting ? 'Unlink' : `Undo confirmation${gameFinal ? '…' : ''}`) : 'Undo rejection'}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function ConfirmEventModal({ e, data, gameFinal, onClose, onPlay }: { e: AiEvent; data: AiEventsResponse; gameFinal: boolean; onClose: () => void; onPlay: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [type, setType] = useState<string>(e.type);
  const [playerId, setPlayerId] = useState(e.suggestedPlayerId ?? '');
  const [tov, setTov] = useState<TurnoverType>(e.turnoverType ?? 'unknown');
  const [value, setValue] = useState(e.value ?? 2);
  const [period, setPeriod] = useState(e.placement?.period ?? 1);
  const [clock, setClock] = useState(e.placement ? clockText(e.placement.clockMs) : '');
  const [final, setFinal] = useState(false);
  const [dupes, setDupes] = useState<{ id: string; type: string; playerId: string | null; period: number; clockMs: number; source: string }[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const opp = type === 'OPP_SCORE';
  const name = (id: string | null) => {
    const r = data.roster.find((x) => x.playerId === id);
    return r ? `#${r.jerseyNumber} ${r.firstName} ${r.lastName}` : 'Team';
  };
  async function submit(extra: { allowDuplicate?: boolean; linkEventId?: string } = {}) {
    const clockMs = parseClock(clock);
    if (clockMs === null) { setError('Enter the game clock as m:ss'); return; }
    setBusy(true);
    setError('');
    try {
      const r = await api<{ linked: boolean }>(`/ai-events/${e.id}/confirm`, {
        body: { playerId: opp ? null : playerId || null, type, turnoverType: type === 'TOV' ? tov : null, value: opp ? value : null, period, clockMs, confirmFinal: final, ...extra },
      });
      await Promise.all(['ai', 'clips', 'stats', 'games', 'player'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      await qc.invalidateQueries({ queryKey: ['videos', 'timeline'] });
      toast(r.linked ? 'Linked to the play already in the box score' : 'Confirmed — added to the box score');
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'possible_duplicate') setDupes((err.details as { candidates: typeof dupes }).candidates);
      else setError(errorMessage(err));
    }
    setBusy(false);
  }
  return (
    <Modal title="Confirm AI suggestion" onClose={onClose}>
      <div style={{ display: 'grid', gap: 10 }}>
        <p className="muted" style={{ margin: 0 }}>
          AI saw: <strong>{EVENT_NAME[e.type]}</strong> at <span className="num">{formatTime(e.videoMs)}</span> — {e.description}{' '}
          <button className="link-btn" type="button" onClick={onPlay}>Play the clip</button>
        </p>
        {e.identity === 'unidentified' && <div className="alert alert-info">The AI could not identify the player: {e.identityReason}. Choose who it was, or record it for the team.</div>}
        <label className="field"><span>Play</span>
          <select className="input" value={type} onChange={(x) => setType(x.target.value)}>
            {CONFIRMABLE.map((t) => <option key={t} value={t}>{EVENT_NAME[t]}</option>)}
          </select>
        </label>
        {opp
          ? <label className="field"><span>Points</span><select className="input" value={value} onChange={(x) => setValue(Number(x.target.value))}>{[1, 2, 3].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
          : (
            <label className="field"><span>Player</span>
              <select className="input" value={playerId} onChange={(x) => setPlayerId(x.target.value)}>
                <option value="">Team / unattributed</option>
                {data.roster.map((r) => <option key={r.playerId} value={r.playerId}>#{r.jerseyNumber} {r.firstName} {r.lastName}{r.playerId === e.suggestedPlayerId ? ' (AI suggestion)' : ''}</option>)}
              </select>
            </label>
          )}
        {type === 'TOV' && (
          <label className="field"><span>Turnover type</span>
            <select className="input" value={tov} onChange={(x) => setTov(x.target.value as TurnoverType)}>{TURNOVER_TYPES.map((t) => <option key={t} value={t}>{TURNOVER_LABELS[t]}</option>)}</select>
          </label>
        )}
        <div style={{ display: 'flex', gap: 10 }}>
          <label className="field" style={{ flex: 1 }}><span>Period</span>
            <input className="input num" type="number" min={1} max={20} value={period} onChange={(x) => setPeriod(Number(x.target.value))} />
          </label>
          <label className="field" style={{ flex: 1 }}><span>Game clock (m:ss)</span>
            <input className="input num" value={clock} onChange={(x) => setClock(x.target.value)} placeholder="5:12" />
          </label>
        </div>
        {e.placement ? <p className="subtle" style={{ margin: 0 }}>Period and clock are estimated from the quarters you marked; adjust them if needed.</p>
          : <p className="subtle" style={{ margin: 0 }}>Mark quarters on the Quarters tab to fill these in automatically.</p>}
        {gameFinal && (
          <label className="check"><input type="checkbox" checked={final} onChange={(x) => setFinal(x.target.checked)} /> This game is final. I confirm changing its official statistics.</label>
        )}
        {dupes && (
          <div className="alert alert-info" role="alert" data-testid="duplicate-warning">
            <strong>This play may already be in the box score.</strong> Link to it to avoid counting it twice:
            <ul style={{ margin: '6px 0', paddingLeft: 18 }}>
              {dupes.map((d) => (
                <li key={d.id}>
                  {EVENT_NAME[d.type] ?? d.type} · {name(d.playerId)} · P{d.period} {clockText(d.clockMs)} ({d.source === 'live' ? 'tracked live' : d.source})
                  {' '}<button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => submit({ linkEventId: d.id })}>Same play — link</button>
                </li>
              ))}
            </ul>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => submit({ allowDuplicate: true })}>It's a different play — record it</button>
          </div>
        )}
        {error && <div className="alert alert-error" role="alert">{error}</div>}
      </div>
      <div className="modal-actions">
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" onClick={() => submit()} disabled={busy || (gameFinal && !final)}>Confirm into box score</button>
      </div>
    </Modal>
  );
}

function TracksSection({ videoId, roster, onSeek, canEdit }: { videoId: string; roster: AiEventsResponse['roster']; onSeek: (ms: number) => void; canEdit: boolean }) {
  const tracks = useTracks(videoId);
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const unidentified = (tracks.data ?? []).filter((t) => t.team !== 'opp');
  const save = async (id: string, playerId: string) => {
    try {
      const r = await api<{ updatedEvents: number }>(`/tracks/${id}`, { method: 'PATCH', body: { playerId: playerId || null } });
      await qc.invalidateQueries({ queryKey: ['ai'] });
      await qc.invalidateQueries({ queryKey: ['clips'] });
      toast(`Player updated${r.updatedEvents ? ` on ${r.updatedEvents} suggestion${r.updatedEvents === 1 ? '' : 's'}` : ''}`);
    } catch (e) { toast(errorMessage(e), 'error'); }
  };
  return (
    <section>
      <button className="btn btn-ghost btn-sm" aria-expanded={open} onClick={() => setOpen((o) => !o)}>Players seen ({unidentified.length})</button>
      {open && (
        <ol className="ai-list" style={{ marginTop: 8 }} data-testid="tracks">
          {unidentified.map((t) => (
            <li key={t.id} className="ai-row">
              <div className="ai-row-main">
                <button className="time-btn num" onClick={() => onSeek(t.firstMs)}>{formatTime(t.firstMs)}</button>
                <span>{t.team === 'us' ? 'Our team' : 'Team unclear'} · {t.jerseyNumber ? `#${t.jerseyNumber} (read ${pctText(t.jerseyConfidence)})` : 'number not legible'}</span>
              </div>
              <div className="subtle">{t.appearance}{t.identityReason ? ` · ${t.identityReason}` : ''}</div>
              {canEdit && (
                <label className="field"><span className="sr-only">Who is this?</span>
                  <select className="input input-sm" value={t.playerId ?? ''} onChange={(e) => save(t.id, e.target.value)} aria-label={`Player seen at ${formatTime(t.firstMs)}`}>
                    <option value="">Not identified</option>
                    {roster.map((r) => <option key={r.playerId} value={r.playerId}>#{r.jerseyNumber} {r.firstName} {r.lastName}</option>)}
                  </select>
                </label>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** Mark a highlight by hand around the current moment. A clip a person makes is verified. */
function ClipMaker({ video, now, canEdit }: { video: Video; now: number; canEdit: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [before, setBefore] = useState(6);
  const [after, setAfter] = useState(3);
  const [category, setCategory] = useState('offense');
  const [playerId, setPlayerId] = useState('');
  const events = useAiEvents(video.id, false);
  if (!canEdit) return null;
  const dur = video.durationMs ?? 0;
  const startMs = Math.max(0, now - before * 1000);
  const endMs = Math.min(dur, now + after * 1000);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api(`/videos/${video.id}/clips`, { body: { startMs, endMs, eventMs: now, title, category, playerId: playerId || null } });
      await qc.invalidateQueries({ queryKey: ['clips'] });
      toast('Clip saved to Highlights');
      setOpen(false);
      setTitle('');
    } catch (err) { toast(errorMessage(err), 'error'); }
  }
  return (
    <section>
      <button className="btn btn-ghost btn-sm" aria-expanded={open} onClick={() => setOpen((o) => !o)}>Make a clip at {formatTime(now)}</button>
      {open && (
        <form onSubmit={save} className="card card-inset" style={{ display: 'grid', gap: 8, marginTop: 8 }}>
          <label className="field"><span>Clip title</span><input className="input" required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          <div style={{ display: 'flex', gap: 8 }}>
            <label className="field" style={{ flex: 1 }}><span>Seconds before</span><input className="input num" type="number" min={0} max={60} value={before} onChange={(e) => setBefore(Number(e.target.value))} /></label>
            <label className="field" style={{ flex: 1 }}><span>Seconds after</span><input className="input num" type="number" min={0} max={60} value={after} onChange={(e) => setAfter(Number(e.target.value))} /></label>
          </div>
          <label className="field"><span>Category</span>
            <select className="input" value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="offense">Offense</option><option value="defense">Defense</option><option value="hustle">Hustle</option><option value="other">Other</option>
            </select>
          </label>
          <label className="field"><span>Player (optional)</span>
            <select className="input" value={playerId} onChange={(e) => setPlayerId(e.target.value)}>
              <option value="">Team clip</option>
              {(events.data?.roster ?? []).map((r) => <option key={r.playerId} value={r.playerId}>#{r.jerseyNumber} {r.firstName} {r.lastName}</option>)}
            </select>
          </label>
          <p className="subtle num" style={{ margin: 0 }}>{formatTime(startMs)}–{formatTime(endMs)}</p>
          <div><button className="btn btn-primary btn-sm" disabled={endMs <= startMs}>Save clip</button></div>
        </form>
      )}
    </section>
  );
}
