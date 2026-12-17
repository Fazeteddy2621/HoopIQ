import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { TURNOVER_LABELS, NOTE_CATEGORY_LABELS, type GameEvent } from '@hoopiq/shared';
import { api, errorMessage } from '../lib/api.ts';
import { useTeam } from '../lib/session.tsx';
import { useToast } from '../lib/toast.tsx';
import {
  formatBytes, formatTime, streamUrl, posterUrl, useTimeline, useVideo,
  type BreakSuggestion, type TimelineEvent, type Video, type VideoPeriod,
} from '../lib/videos.ts';
import { usePendingNotes, NoteModal } from '../components/Notes.tsx';
import { useGameOptions, usePlayerOptions } from './NotesPage.tsx';
import { EVENT_LABEL } from './LiveGamePage.tsx';
import { VideoTimeline, LANES, periodName, type Lane, type Marker } from '../components/VideoTimeline.tsx';
import { DeleteVideoModal, Pipeline, ProgressBar } from '../components/VideoBits.tsx';
import { Icon } from '../components/Icon.tsx';
import { AiPanel } from '../components/AiReview.tsx';
import { ClipsPanel } from '../components/VideoClips.tsx';
import { useAiEnabled } from '../lib/ai.ts';

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
type Tab = 'plays' | 'clips' | 'ai' | 'quarters' | 'notes' | 'game' | 'details';
const TABS: Tab[] = ['plays', 'clips', 'ai', 'quarters', 'notes', 'game', 'details'];

function laneOf(e: TimelineEvent): Lane {
  if (e.type === 'OPP_SCORE' || (e.type === 'SCORE_ADJUST' && e.team === 'opp')) return 'opp';
  if (['FG2_MADE', 'FG3_MADE', 'FT_MADE'].includes(e.type) || e.type === 'SCORE_ADJUST') return 'us';
  if (e.type === 'TOV') return 'tov';
  return 'other';
}

export function VideoPage() {
  const { id } = useParams();
  const { team } = useTeam();
  const navigate = useNavigate();
  const q = useVideo(id);
  const ready = q.data?.video.status === 'ready';
  const timeline = useTimeline(id, ready);
  const players = usePlayerOptions(team?.id);
  const pending = usePendingNotes(team?.id);
  const videoRef = useRef<HTMLVideoElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const aiEnabled = useAiEnabled();
  const [params] = useSearchParams();
  const startAt = Number(params.get('t'));
  const [tab, setTab] = useState<Tab>(() => (TABS.includes(params.get('tab') as Tab) ? params.get('tab') as Tab : 'plays'));
  const [playError, setPlayError] = useState('');

  const seek = useCallback((ms: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = Math.max(0, ms / 1000);
    setNow(Math.max(0, ms));
  }, []);
  /** Seek and start playing, e.g. to review an AI suggestion with a few seconds of build-up. */
  const playFrom = useCallback((ms: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = Math.max(0, ms / 1000);
    setNow(Math.max(0, ms));
    void v.play().catch((e: Error) => setPlayError(e.message));
  }, []);
  const toggle = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) void v.play().catch((e: Error) => setPlayError(e.message)); else v.pause();
  }, []);
  const fullscreen = useCallback(() => {
    const el = stageRef.current;
    const v = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (el?.requestFullscreen) void el.requestFullscreen().catch(() => v?.webkitEnterFullscreen?.());
    else v?.webkitEnterFullscreen?.(); // iPhone Safari: only the video element can go fullscreen
  }, []);

  if (q.isPending) return <div className="page"><p className="muted">Loading video…</p></div>;
  if (q.error || !q.data) return <div className="page empty"><h3>Video not found</h3><p>{errorMessage(q.error)}</p><Link to="/hoopiq">Back to HoopIQ</Link></div>;
  const { video, job, game, role } = q.data;
  const canEdit = role !== 'viewer';
  const regulation = team?.settings.periods ?? 4;

  if (!ready) {
    return (
      <div className="page" style={{ maxWidth: 820 }}>
        <div className="page-head"><div><div className="eyebrow"><Link to="/hoopiq">HoopIQ</Link></div><h1>{video.title}</h1></div></div>
        <div className="card">
          <Pipeline video={video} job={job} />
          <ProgressBar value={job?.progress ?? 0} label="Processing progress" tone={video.status === 'failed' ? 'danger' : undefined} />
          <p className="muted">{video.status === 'failed' ? video.error : 'This video is not ready to watch yet.'} <Link to="/hoopiq/processing">Open the Processing Center</Link></p>
        </div>
      </div>
    );
  }

  const durationMs = video.durationMs ?? 0;
  const tl = timeline.data;
  const periods = tl?.periods ?? q.data.periods;
  const playerLabel = new Map(players.map((p) => [p.id, p.label]));
  const describeEvent = (e: TimelineEvent) => {
    const who = e.playerId ? playerLabel.get(e.playerId) ?? 'Player' : 'Team';
    if (e.type === 'OPP_SCORE') return `Opponent +${e.value}`;
    if (e.type === 'SCORE_ADJUST') return `Score correction ${(e.value ?? 0) > 0 ? '+' : ''}${e.value}`;
    if (e.type === 'TOV') return `${who} · Turnover (${TURNOVER_LABELS[e.turnoverType ?? 'unknown']})`;
    return `${who} · ${EVENT_LABEL[e.type]}`;
  };
  const localNotes = pending.filter((n) => n.videoId === video.id && n.videoMs !== null && !tl?.notes.some((x) => x.id === n.id));
  const notes = [...(tl?.notes ?? []), ...localNotes.map((n) => ({ id: n.id, body: n.body, category: n.category, playerId: n.playerId, videoMs: n.videoMs!, noteDate: n.noteDate, version: 0, unsynced: true }))]
    .sort((a, b) => a.videoMs - b.videoMs);
  const markers: Marker[] = [
    ...(tl?.events ?? []).map((e) => ({ id: e.id, ms: e.videoMs, lane: laneOf(e), label: describeEvent(e) })),
    ...notes.map((n) => ({ id: n.id, ms: n.videoMs, lane: 'notes' as const, label: `Note: ${n.body.slice(0, 60)}` })),
  ];
  const currentPeriod = [...periods].reverse().find((p) => p.startMs <= now && (p.endMs === null || now < p.endMs));

  return (
    <div className="page video-page"
      onKeyDown={(e) => {
        const t = e.target as HTMLElement;
        if (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.closest('[role="dialog"]')) return;
        if (e.key === ' ' || e.key === 'k') { if (t.tagName === 'BUTTON' && e.key === ' ') return; e.preventDefault(); toggle(); }
        else if (e.key === 'j') seek(now - 10_000);
        else if (e.key === 'l') seek(now + 10_000);
        else if (e.key === 'f') fullscreen();
      }}>
      <div className="page-head">
        <div style={{ minWidth: 0 }}>
          <div className="eyebrow"><Link to="/hoopiq">HoopIQ</Link>{game ? ` · vs ${game.opponent}` : ''}</div>
          <h1 className="ellipsis">{video.title}</h1>
        </div>
      </div>

      <div className="video-layout">
        <div className="video-main">
          <div className="video-stage" ref={stageRef}>
            <video
              ref={videoRef}
              src={streamUrl(video.id)}
              poster={video.hasPoster ? posterUrl(video) : undefined}
              playsInline
              preload="metadata"
              aria-label={`${video.title} video`}
              data-testid="video"
              onClick={toggle}
              onLoadedMetadata={() => { if (startAt > 0) seek(startAt); }}
              onTimeUpdate={(e) => setNow(Math.round(e.currentTarget.currentTime * 1000))}
              onPlay={() => { setPlaying(true); setPlayError(''); }}
              onPause={() => setPlaying(false)}
              onRateChange={(e) => setRate(e.currentTarget.playbackRate)}
              onError={() => setPlayError(video.hasPlaybackCopy ? 'The video could not be played.' : `This browser can’t play the ${video.videoCodec ?? 'video'} format. Try Safari, or re-upload as H.264 MP4.`)}
            />
          </div>
          {playError && <div className="alert alert-error" role="alert" style={{ marginTop: 8 }}>{playError}</div>}

          <div className="player-bar" role="group" aria-label="Playback controls">
            <button className="btn btn-ghost icon-btn" onClick={() => seek(now - 5000)} aria-label="Back 5 seconds"><Icon name="back5" /></button>
            <button className="btn btn-primary icon-btn" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'}><Icon name={playing ? 'pause' : 'play'} /></button>
            <button className="btn btn-ghost icon-btn" onClick={() => seek(now + 5000)} aria-label="Forward 5 seconds"><Icon name="fwd5" /></button>
            <span className="num player-time" data-testid="current-time">{formatTime(now)} <span className="subtle">/ {formatTime(durationMs)}</span></span>
            {currentPeriod && <span className="badge badge-accent">{periodName(currentPeriod.period, regulation)}</span>}
            <span style={{ flex: 1 }} />
            <label className="sr-only" htmlFor="speed">Playback speed</label>
            <select id="speed" className="input input-sm" value={rate} onChange={(e) => { const r = Number(e.target.value); if (videoRef.current) videoRef.current.playbackRate = r; setRate(r); }}>
              {SPEEDS.map((s) => <option key={s} value={s}>{s}×</option>)}
            </select>
            <button className="btn btn-ghost icon-btn" onClick={fullscreen} aria-label="Fullscreen"><Icon name="fullscreen" /></button>
          </div>

          {periods.length > 0 && (
            <nav className="quarter-nav" aria-label="Jump to quarter">
              {periods.map((p) => (
                <button key={p.period} className="btn btn-ghost btn-sm" aria-pressed={currentPeriod?.period === p.period} onClick={() => seek(p.startMs)}>
                  {periodName(p.period, regulation)} <span className="subtle num">{formatTime(p.startMs)}</span>
                </button>
              ))}
            </nav>
          )}

          <VideoTimeline durationMs={durationMs} currentMs={now} periods={periods} regulation={regulation}
            breaks={tl?.breakSuggestions ?? []} markers={markers} sprite={video.sprite}
            spriteUrl={video.hasSprite ? `/api/videos/${video.id}/sprite.jpg?v=${encodeURIComponent(video.updatedAt)}` : null} onSeek={seek} />
          <p className="subtle shortcut-hint">Shortcuts: Space play/pause · J/L back/forward 10 s · F fullscreen · arrow keys on the timeline move 5 s.</p>
        </div>

        <aside className="card video-side">
          <div className="tabs" role="tablist" aria-label="Video panels">
            {([['plays', 'Plays'], ['clips', 'Clips'], ...(aiEnabled ? [['ai', 'AI review'] as const] : []), ['quarters', 'Quarters'], ['notes', 'Notes'], ['game', 'Game'], ['details', 'Details']] as const).map(([k, label]) => (
              <button key={k} role="tab" aria-selected={tab === k} aria-controls={`panel-${k}`} id={`tab-${k}`} onClick={() => setTab(k)}>{label}</button>
            ))}
          </div>
          <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="side-body">
            {tab === 'plays' && <PlaysPanel video={video} hasGame={!!game} events={tl?.events ?? []} outside={tl?.eventsOutsideVideo ?? 0} describe={describeEvent} onSeek={seek} onGoToGame={() => setTab('game')} regulation={regulation} />}
            {tab === 'clips' && <ClipsPanel video={video} now={now} onPlayFrom={playFrom} canEdit={canEdit} />}
            {tab === 'ai' && aiEnabled && <AiPanel video={video} gameFinal={game?.status === 'final'} periods={periods} now={now} onSeek={seek} onPlayFrom={playFrom} canEdit={canEdit} regulation={regulation} />}
            {tab === 'quarters' && <QuartersPanel key={JSON.stringify(periods)} video={video} periods={periods} breaks={tl?.breakSuggestions ?? []} now={now} onSeek={seek} canEdit={canEdit} regulation={regulation} />}
            {tab === 'notes' && <NotesPanel video={video} notes={notes} now={now} onSeek={seek} canEdit={canEdit} playerLabel={playerLabel} />}
            {tab === 'game' && <GamePanel video={video} now={now} canEdit={canEdit} />}
            {tab === 'details' && <DetailsPanel video={video} segmentCount={q.data.segmentCount} canEdit={canEdit} onDeleted={() => navigate('/hoopiq')} />}
          </div>
        </aside>
      </div>
    </div>
  );
}

function TimeButton({ ms, onSeek }: { ms: number; onSeek: (ms: number) => void }) {
  return <button className="time-btn num" onClick={() => onSeek(ms)} aria-label={`Jump to ${formatTime(ms)}`}>{formatTime(ms)}</button>;
}

function PlaysPanel({ video, hasGame, events, outside, describe, onSeek, onGoToGame, regulation }: {
  video: Video; hasGame: boolean; events: TimelineEvent[]; outside: number; describe: (e: TimelineEvent) => string;
  onSeek: (ms: number) => void; onGoToGame: () => void; regulation: number;
}) {
  const [lanes, setLanes] = useState<Set<Lane>>(new Set(['us', 'opp', 'tov', 'other']));
  if (!hasGame) {
    return <div className="muted">Link this video to a tracked game to see its plays on the timeline. <button className="link-btn" onClick={onGoToGame}>Link a game</button></div>;
  }
  if (!video.videoStartAt) {
    return <div className="muted">This recording has no start time, so tracked plays can’t be placed yet. <button className="link-btn" onClick={onGoToGame}>Sync it to a play</button></div>;
  }
  const shown = events.filter((e) => lanes.has(laneOf(e)));
  return (
    <div>
      <div className="chip-row" role="group" aria-label="Show plays">
        {LANES.filter((l) => l.key !== 'notes').map((l) => (
          <button key={l.key} className="chip" aria-pressed={lanes.has(l.key)} onClick={() => setLanes((s) => { const n = new Set(s); if (n.has(l.key)) n.delete(l.key); else n.add(l.key); return n; })}>
            <span className={`chip-dot tl-${l.key}`} aria-hidden="true" />{l.label}
          </button>
        ))}
      </div>
      <p className="subtle">Plays are placed using the time they were tracked. If they look early or late, adjust the sync on the Game tab.</p>
      {outside > 0 && <p className="subtle">{outside} tracked play{outside === 1 ? ' falls' : 's fall'} outside this recording.</p>}
      {!shown.length && <p className="muted">No plays to show.</p>}
      <ol className="event-list" data-testid="timeline-events">
        {shown.map((e) => (
          <li key={e.id}>
            <TimeButton ms={e.videoMs} onSeek={onSeek} />
            <span className={`chip-dot tl-${laneOf(e)}`} aria-hidden="true" />
            <span className="ellipsis">{describe(e)}</span>
            <span className="subtle num" style={{ marginLeft: 'auto' }}>{periodName(e.period, regulation)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

type Draft = { period: number; startMs: number; endMs: number | null };

function QuartersPanel({ video, periods, breaks, now, onSeek, canEdit, regulation }: {
  video: Video; periods: VideoPeriod[]; breaks: BreakSuggestion[]; now: number; onSeek: (ms: number) => void; canEdit: boolean; regulation: number;
}) {
  const toast = useToast();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Draft[]>(() => periods.map(({ period, startMs, endMs }) => ({ period, startMs, endMs })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dirty = JSON.stringify(draft) !== JSON.stringify(periods.map(({ period, startMs, endMs }) => ({ period, startMs, endMs })));
  const set = (period: number, p: Partial<Draft>) => setDraft((d) => d.map((x) => (x.period === period ? { ...x, ...p } : x)));
  const next = (draft[draft.length - 1]?.period ?? 0) + 1;

  function applyBreak(b: BreakSuggestion) {
    setDraft((d) => {
      const before = [...d].reverse().find((p) => p.startMs < b.startMs);
      if (!before) return d;
      const after = d.find((p) => p.period === before.period + 1);
      const out = d.map((p) => (p.period === before.period ? { ...p, endMs: b.startMs } : p));
      if (after) return out.map((p) => (p.period === after.period ? { ...p, startMs: b.endMs } : p));
      return [...out, { period: before.period + 1, startMs: b.endMs, endMs: null }];
    });
  }

  async function save() {
    setBusy(true);
    setError('');
    try {
      await api(`/videos/${video.id}/periods`, { method: 'PUT', body: { periods: draft } });
      await qc.invalidateQueries({ queryKey: ['videos'] });
      toast('Quarters saved');
    } catch (e) { setError(errorMessage(e)); }
    setBusy(false);
  }

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <p className="subtle" style={{ margin: 0 }}>Quarters are only ever set by you. Play to where a quarter starts or ends and use “Set to {formatTime(now)}”.</p>
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      {draft.length === 0 && <p className="muted" style={{ margin: 0 }}>No quarters marked yet.</p>}
      <ol className="period-list" data-testid="period-list">
        {draft.map((p) => (
          <li key={p.period}>
            <strong>{periodName(p.period, regulation)}</strong>
            <span className="period-times">
              <TimeButton ms={p.startMs} onSeek={onSeek} /> – {p.endMs === null ? <span className="subtle">end not set</span> : <TimeButton ms={p.endMs} onSeek={onSeek} />}
            </span>
            {canEdit && (
              <span className="period-actions">
                <button className="btn btn-ghost btn-sm" onClick={() => set(p.period, { startMs: now })} aria-label={`Set ${periodName(p.period, regulation)} start to ${formatTime(now)}`}>Start here</button>
                <button className="btn btn-ghost btn-sm" onClick={() => set(p.period, { endMs: now })} aria-label={`Set ${periodName(p.period, regulation)} end to ${formatTime(now)}`}>End here</button>
                {p.period === draft[draft.length - 1]?.period && (
                  <button className="btn btn-ghost btn-sm icon-btn" onClick={() => setDraft((d) => d.slice(0, -1))} aria-label={`Remove ${periodName(p.period, regulation)}`}><Icon name="trash" /></button>
                )}
              </span>
            )}
          </li>
        ))}
      </ol>
      {canEdit && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn-ghost btn-sm" onClick={() => setDraft((d) => [...d, { period: next, startMs: now, endMs: null }])} disabled={next > 20}>
            <Icon name="flag" />Start {periodName(next, regulation)} at {formatTime(now)}
          </button>
          <button className="btn btn-primary btn-sm" onClick={save} disabled={!dirty || busy}>Save quarters</button>
          {dirty && <button className="btn btn-ghost btn-sm" onClick={() => setDraft(periods.map(({ period, startMs, endMs }) => ({ period, startMs, endMs })))}>Discard changes</button>}
        </div>
      )}

      <h3 style={{ margin: '8px 0 0' }}>Possible breaks</h3>
      {breaks.length === 0
        ? <p className="subtle" style={{ margin: 0 }}>No long stoppages were detected (black or frozen picture). That’s normal when the camera kept rolling through breaks: mark quarters by hand.</p>
        : (
          <>
            <p className="subtle" style={{ margin: 0 }}>Stretches where the picture went black or froze. They are suggestions only; check each one before using it.</p>
            <ul className="period-list" data-testid="break-list">
              {breaks.map((b, i) => {
                const before = [...draft].reverse().find((p) => p.startMs < b.startMs);
                return (
                  <li key={i}>
                    <span className="period-times"><TimeButton ms={b.startMs} onSeek={onSeek} /> – <TimeButton ms={b.endMs} onSeek={onSeek} /></span>
                    <span className="subtle">{b.signals.map((s) => (s === 'black' ? 'black picture' : s === 'frozen' ? 'frozen picture' : 'silence')).join(', ')}</span>
                    {canEdit && (
                      <button className="btn btn-ghost btn-sm" disabled={!before} onClick={() => applyBreak(b)}
                        title={before ? undefined : 'Mark the quarter before this break first'}>
                        {before ? `Use as break after ${periodName(before.period, regulation)}` : 'Mark the quarter before it first'}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
    </div>
  );
}

function NotesPanel({ video, notes, now, onSeek, canEdit, playerLabel }: {
  video: Video; now: number; onSeek: (ms: number) => void; canEdit: boolean; playerLabel: Map<string, string>;
  notes: { id: string; body: string; category: keyof typeof NOTE_CATEGORY_LABELS; playerId: string | null; videoMs: number; unsynced?: boolean }[];
}) {
  const { team } = useTeam();
  const players = usePlayerOptions(team?.id);
  const games = useGameOptions(team?.id);
  const [adding, setAdding] = useState<number | null>(null);
  return (
    <div>
      {canEdit && (
        <button className="btn btn-primary btn-sm" onClick={() => { setAdding(now); }} style={{ marginBottom: 12 }}>
          <Icon name="plus" />Add note at {formatTime(now)}
        </button>
      )}
      {!notes.length && <p className="muted">No notes on this video yet. Pause on a moment and add one; it appears on the timeline and in Notes.</p>}
      <ol className="event-list" data-testid="video-notes">
        {notes.map((n) => (
          <li key={n.id} style={{ alignItems: 'flex-start' }}>
            <TimeButton ms={n.videoMs} onSeek={onSeek} />
            <div style={{ minWidth: 0 }}>
              <div style={{ whiteSpace: 'pre-wrap' }}>{n.body}</div>
              <div className="subtle">{NOTE_CATEGORY_LABELS[n.category]}{n.playerId ? ` · ${playerLabel.get(n.playerId) ?? 'Player'}` : ''}{n.unsynced ? ' · not synced yet' : ''}</div>
            </div>
          </li>
        ))}
      </ol>
      {adding !== null && team && (
        <NoteModal teamId={team.id} players={players} games={games} defaults={{ gameId: video.gameId }}
          video={{ videoId: video.id, videoMs: adding, label: `At ${formatTime(adding)} in “${video.title}”` }}
          onClose={() => setAdding(null)} />
      )}
    </div>
  );
}

function GamePanel({ video, now, canEdit }: { video: Video; now: number; canEdit: boolean }) {
  const { team } = useTeam();
  const toast = useToast();
  const qc = useQueryClient();
  const games = useGameOptions(team?.id);
  const [gameId, setGameId] = useState(video.gameId ?? '');
  const [eventId, setEventId] = useState('');
  const [busy, setBusy] = useState(false);
  const gameQ = useQuery({
    queryKey: ['games', 'detail', video.gameId],
    enabled: !!video.gameId,
    queryFn: () => api<{ events: GameEvent[] }>(`/games/${video.gameId}`),
  });
  const plays = useMemo(() => (gameQ.data?.events ?? [])
    .filter((e) => !e.voidedAt && !['SUB_IN', 'SUB_OUT', 'PERIOD_START', 'PERIOD_END'].includes(e.type)), [gameQ.data]);
  useEffect(() => { setGameId(video.gameId ?? ''); }, [video.gameId]);

  async function patch(body: Record<string, unknown>, msg: string) {
    setBusy(true);
    try {
      await api(`/videos/${video.id}`, { method: 'PATCH', body: { version: video.version, ...body } });
      await qc.invalidateQueries({ queryKey: ['videos'] });
      toast(msg);
    } catch (e) { toast(errorMessage(e), 'error'); }
    setBusy(false);
  }
  const start = video.videoStartAt ? Date.parse(video.videoStartAt) : null;
  const play = plays.find((e) => e.id === eventId);

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="field">
        <label htmlFor="vg-game">Tracked game</label>
        <div style={{ display: 'flex', gap: 8 }}>
          <select id="vg-game" className="input" value={gameId} onChange={(e) => setGameId(e.target.value)} disabled={!canEdit}>
            <option value="">Not linked</option>
            {games.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
          </select>
          {canEdit && <button className="btn btn-primary btn-sm" disabled={busy || gameId === (video.gameId ?? '')} onClick={() => patch({ gameId: gameId || null }, gameId ? 'Game linked' : 'Game unlinked')}>Save</button>}
        </div>
      </div>

      {video.gameId && (
        <section aria-labelledby="sync-h" style={{ display: 'grid', gap: 10 }}>
          <h3 id="sync-h" style={{ margin: 0 }}>Sync with tracked plays</h3>
          <p className="subtle" style={{ margin: 0 }}>
            {start === null
              ? 'This recording has no start time in its metadata. Sync it to one tracked play below and the rest line up.'
              : `Recording starts at ${new Date(start).toLocaleString()}${video.recordedAt && video.videoStartAt === video.recordedAt ? ' (from the camera)' : ' (set by you)'}.`}
          </p>
          {canEdit && (
            <>
              <div className="field">
                <label htmlFor="vg-play">1. Choose a play you can find in the video</label>
                <select id="vg-play" className="input" value={eventId} onChange={(e) => setEventId(e.target.value)}>
                  <option value="">Choose a tracked play…</option>
                  {plays.map((e) => <option key={e.id} value={e.id}>{`Q${e.period} ${formatTime(e.clockMs)} · ${e.type === 'OPP_SCORE' ? `Opponent +${e.value}` : EVENT_LABEL[e.type]}`}</option>)}
                </select>
              </div>
              <div>
                <div className="subtle" style={{ marginBottom: 6 }}>2. Pause the video where that play happens ({formatTime(now)} now), then:</div>
                <button className="btn btn-primary btn-sm" disabled={!play || busy}
                  onClick={() => play && patch({ videoStartAt: new Date(Date.parse(play.recordedAt) - now).toISOString() }, 'Plays synced to the video')}>
                  <Icon name="link" />It happens at {formatTime(now)}
                </button>
              </div>
              {start !== null && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span className="subtle">Fine-tune:</span>
                  <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => patch({ videoStartAt: new Date(start + 1000).toISOString() }, 'Plays moved 1 s earlier')}>Plays 1 s earlier</button>
                  <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => patch({ videoStartAt: new Date(start - 1000).toISOString() }, 'Plays moved 1 s later')}>Plays 1 s later</button>
                  {video.recordedAt && video.videoStartAt !== video.recordedAt && (
                    <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => patch({ videoStartAt: video.recordedAt }, 'Using the camera’s start time')}>Use camera time</button>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}

function DetailsPanel({ video, segmentCount, canEdit, onDeleted }: { video: Video; segmentCount: number; canEdit: boolean; onDeleted: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [title, setTitle] = useState(video.title);
  const [deleting, setDeleting] = useState(false);
  return (
    <div style={{ display: 'grid', gap: 14 }}>
      {canEdit && (
        <form className="field" onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api(`/videos/${video.id}`, { method: 'PATCH', body: { version: video.version, title: title.trim() } });
            await qc.invalidateQueries({ queryKey: ['videos'] });
            toast('Title saved');
          } catch (err) { toast(errorMessage(err), 'error'); }
        }}>
          <label htmlFor="vd-title">Title</label>
          <div style={{ display: 'flex', gap: 8 }}>
            <input id="vd-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} required />
            <button className="btn btn-ghost btn-sm" disabled={!title.trim() || title.trim() === video.title}>Save</button>
          </div>
        </form>
      )}
      <dl className="kv" data-testid="video-details">
        <dt>File</dt><dd className="ellipsis">{video.originalFilename}</dd>
        <dt>Size</dt><dd>{formatBytes(video.sizeBytes)}</dd>
        <dt>Duration</dt><dd>{formatTime(video.durationMs)}</dd>
        <dt>Resolution</dt><dd>{video.width && video.height ? `${video.width}×${video.height}` : '—'}{video.fps ? ` · ${video.fps} fps` : ''}</dd>
        <dt>Format</dt><dd>{video.videoCodec ?? '—'}{video.audioCodec ? ` / ${video.audioCodec}` : ' · no audio'}</dd>
        <dt>Playback</dt><dd>{video.hasPlaybackCopy ? 'Browser copy (original kept)' : 'Original file'}</dd>
        <dt>Recorded</dt><dd>{video.recordedAt ? new Date(video.recordedAt).toLocaleString() : 'Not in file'}</dd>
        <dt>Segments</dt><dd>{segmentCount} × {Math.round(((video.durationMs ?? 0) / Math.max(1, segmentCount)) / 60000) || '<1'} min, the recording divided for processing</dd>
      </dl>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <a className="btn btn-ghost btn-sm" href={`/api/videos/${video.id}/original`} download><Icon name="download" />Download original</a>
        {canEdit && <button className="btn btn-danger btn-sm" onClick={() => setDeleting(true)}><Icon name="trash" />Delete video</button>}
      </div>
      {deleting && <DeleteVideoModal video={video} onClose={() => setDeleting(false)} onDeleted={onDeleted} />}
    </div>
  );
}
