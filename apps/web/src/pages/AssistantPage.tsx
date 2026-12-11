import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api.ts';
import { useTeam } from '../lib/session.tsx';
import { useToast } from '../lib/toast.tsx';
import { useAiStatus, useReports, money, type AiReport, type ChatMessage, type Conversation } from '../lib/ai.ts';
import { Markdown } from '../components/Markdown.tsx';
import { ConfirmModal } from '../components/Modal.tsx';
import { Icon } from '../components/Icon.tsx';
import { useGameOptions, usePlayerOptions } from './NotesPage.tsx';

const SUGGESTIONS = [
  'Who is our most efficient scorer this season?',
  'What are our most common turnovers, and who commits them?',
  'Summarise our last game.',
];

export function AiUnavailable({ reason }: { reason: string | null }) {
  return (
    <div className="alert alert-info" role="status" data-testid="ai-unavailable">
      <strong>The AI assistant is unavailable on this server.</strong> {reason ?? ''} Your statistics, notes, film breakdowns and highlights keep working without it.
    </div>
  );
}

export function AssistantPage() {
  const { team } = useTeam();
  const status = useAiStatus().data;
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'reports' ? 'reports' : 'chat';
  if (!team) return null;
  return (
    <div className="page" style={{ maxWidth: 1040 }}>
      <div className="page-head"><div><div className="eyebrow"><Link to="/hoopiq">HoopIQ</Link></div><h1>Assistant</h1></div></div>
      {status && !status.configured && <AiUnavailable reason={status.reason} />}
      <div className="tabs" role="tablist" aria-label="Assistant" style={{ margin: '12px 0' }}>
        <button role="tab" aria-selected={tab === 'chat'} onClick={() => setParams({})}>Chat</button>
        <button role="tab" aria-selected={tab === 'reports'} onClick={() => setParams({ tab: 'reports' })}>Reports</button>
      </div>
      {tab === 'chat' ? <Chat teamId={team.id} configured={!!status?.configured} /> : <Reports teamId={team.id} configured={!!status?.configured} />}
    </div>
  );
}

function Chat({ teamId, configured }: { teamId: string; configured: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const convs = useQuery({ queryKey: ['ai', 'conversations', teamId], queryFn: () => api<{ conversations: Conversation[] }>(`/teams/${teamId}/ai/conversations`).then((r) => r.conversations) });
  const [current, setCurrent] = useState<string | null>(null);
  const thread = useQuery({
    queryKey: ['ai', 'conversation', current], enabled: !!current,
    queryFn: () => api<{ conversation: Conversation; messages: ChatMessage[] }>(`/ai/conversations/${current}`),
  });
  const [text, setText] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState<Conversation | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const messages = current ? thread.data?.messages ?? [] : [];
  useEffect(() => { end.current?.scrollIntoView?.({ block: 'end' }); }, [messages.length, pending]);

  async function send(message: string) {
    if (!message.trim() || pending) return;
    setPending(message);
    setError('');
    setText('');
    try {
      const r = current
        ? await api<{ conversation: Conversation; messages: ChatMessage[] }>(`/ai/conversations/${current}/messages`, { body: { message } })
        : await api<{ conversation: Conversation; messages: ChatMessage[] }>(`/teams/${teamId}/ai/conversations`, { body: { message } });
      qc.setQueryData(['ai', 'conversation', r.conversation.id], r);
      setCurrent(r.conversation.id);
      await qc.invalidateQueries({ queryKey: ['ai', 'conversations', teamId] });
    } catch (e) {
      setError(errorMessage(e));
      setText(message);
    }
    setPending(null);
  }
  async function remove(c: Conversation) {
    try {
      await api(`/ai/conversations/${c.id}`, { method: 'DELETE' });
      if (current === c.id) setCurrent(null);
      await qc.invalidateQueries({ queryKey: ['ai', 'conversations', teamId] });
    } catch (e) { toast(errorMessage(e), 'error'); }
    setDeleting(null);
  }
  const lastFailed = messages.at(-1)?.status === 'error' ? messages.at(-2) : undefined;

  return (
    <div className="chat-layout">
      <nav className="card chat-list" aria-label="Conversations">
        <button className="btn btn-ghost btn-sm" onClick={() => { setCurrent(null); setError(''); }} disabled={!configured}><Icon name="plus" />New chat</button>
        <ul className="list">
          {convs.data?.map((c) => (
            <li key={c.id} className="chat-list-row">
              <button className="link-btn" aria-current={current === c.id ? 'true' : undefined} onClick={() => setCurrent(c.id)}>{c.title}</button>
              <button className="btn btn-ghost btn-sm icon-btn" aria-label={`Delete conversation ${c.title}`} onClick={() => setDeleting(c)}><Icon name="trash" /></button>
            </li>
          ))}
        </ul>
        {convs.data?.length === 0 && <p className="subtle">Your conversations are private to you.</p>}
      </nav>
      <section className="card chat-main" aria-label="Chat">
        <div className="chat-messages" aria-live="polite" data-testid="chat-messages">
          {!current && !pending && (
            <div className="empty" style={{ padding: 24 }}>
              <h3>Ask about your team</h3>
              <p>Answers come from your official statistics, notes and confirmed video plays, with links to the moments on film.</p>
              {configured && <div className="chip-row" style={{ justifyContent: 'center' }}>{SUGGESTIONS.map((s) => <button key={s} className="chip" onClick={() => send(s)}>{s}</button>)}</div>}
            </div>
          )}
          {messages.map((m) => (
            <div key={m.id} className={`bubble bubble-${m.role}${m.status === 'error' ? ' bubble-error' : ''}`} data-testid={`msg-${m.role}`}>
              {m.status === 'error'
                ? <><strong>The assistant couldn’t answer.</strong> {m.error}</>
                : m.role === 'assistant' ? <Markdown text={m.content} /> : m.content}
              {m.role === 'assistant' && m.status === 'complete' && m.toolsUsed.length > 0 && (
                <div className="subtle" style={{ marginTop: 6, fontSize: 12 }}>Checked: {[...new Set(m.toolsUsed)].map((t) => t.replace(/_/g, ' ')).join(', ')}</div>
              )}
            </div>
          ))}
          {pending && (
            <>
              <div className="bubble bubble-user">{pending}</div>
              <div className="bubble bubble-assistant muted" role="status">Looking through your team’s data…</div>
            </>
          )}
          {lastFailed && !pending && <div><button className="btn btn-ghost btn-sm" onClick={() => send(lastFailed.content)}>Try again</button></div>}
          <div ref={end} />
        </div>
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        <form className="chat-input" onSubmit={(e) => { e.preventDefault(); void send(text); }}>
          <label className="sr-only" htmlFor="chat-text">Message</label>
          <textarea id="chat-text" className="input" rows={2} maxLength={4000} value={text} disabled={!configured || !!pending}
            placeholder={configured ? 'Ask a question about your team, players or games' : 'The assistant is unavailable'}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(text); } }} />
          <button className="btn btn-primary" disabled={!configured || !!pending || !text.trim()}>Send</button>
        </form>
      </section>
      {deleting && <ConfirmModal title="Delete conversation?" body={`“${deleting.title}” will be deleted.`} confirmLabel="Delete" danger onConfirm={() => remove(deleting)} onClose={() => setDeleting(null)} />}
    </div>
  );
}

export function ReportForm({ teamId, configured, fixedPlayerId, onCreated }: { teamId: string; configured: boolean; fixedPlayerId?: string; onCreated?: (r: AiReport) => void }) {
  const players = usePlayerOptions(teamId);
  const games = useGameOptions(teamId);
  const qc = useQueryClient();
  const [kind, setKind] = useState<'player' | 'team' | 'game'>(fixedPlayerId ? 'player' : 'team');
  const [playerId, setPlayerId] = useState(fixedPlayerId ?? '');
  const [gameId, setGameId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api<{ report: AiReport }>(`/teams/${teamId}/ai/reports`, { body: { kind, playerId: kind === 'player' ? playerId : undefined, gameId: kind === 'game' ? gameId : undefined } });
      await qc.invalidateQueries({ queryKey: ['ai', 'reports', teamId] });
      onCreated?.(r.report);
    } catch (err) { setError(errorMessage(err)); }
    setBusy(false);
  }
  return (
    <form onSubmit={create} style={{ display: 'grid', gap: 10 }}>
      {!fixedPlayerId && (
        <div className="form-row">
          <label className="field"><span>Report</span>
            <select className="input" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
              <option value="team">Team</option><option value="player">Player</option><option value="game">Game</option>
            </select>
          </label>
          {kind === 'player' && (
            <label className="field"><span>Player</span>
              <select className="input" required value={playerId} onChange={(e) => setPlayerId(e.target.value)}>
                <option value="">Choose a player</option>{players.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
            </label>
          )}
          {kind === 'game' && (
            <label className="field"><span>Game</span>
              <select className="input" required value={gameId} onChange={(e) => setGameId(e.target.value)}>
                <option value="">Choose a game</option>{games.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
              </select>
            </label>
          )}
        </div>
      )}
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      <div><button className="btn btn-primary" disabled={!configured || busy}>{busy ? 'Writing report… (can take a minute)' : 'Generate AI report'}</button></div>
    </form>
  );
}

function Reports({ teamId, configured }: { teamId: string; configured: boolean }) {
  const reports = useReports(teamId);
  const role = useTeam().team?.role;
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {role !== 'viewer' && <div className="card"><h2 style={{ marginTop: 0 }}>New report</h2><ReportForm teamId={teamId} configured={configured} onCreated={(r) => setOpen(r.id)} /></div>}
      {reports.data?.length === 0 && <p className="muted">No AI reports yet.</p>}
      {reports.data?.map((r) => <ReportCard key={r.id} r={r} open={open === r.id} onToggle={() => setOpen(open === r.id ? null : r.id)} />)}
    </div>
  );
}

export function ReportCard({ r, open, onToggle }: { r: AiReport; open: boolean; onToggle: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [deleting, setDeleting] = useState(false);
  async function remove() {
    try {
      await api(`/ai/reports/${r.id}`, { method: 'DELETE' });
      await qc.invalidateQueries({ queryKey: ['ai', 'reports'] });
    } catch (e) { toast(errorMessage(e), 'error'); }
    setDeleting(false);
  }
  return (
    <article className="card" data-testid="ai-report">
      <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
        <button className="link-btn" aria-expanded={open} onClick={onToggle} style={{ flex: 1, textAlign: 'left', textDecoration: 'none' }}><strong>{r.title}</strong></button>
        <span className="subtle num">{new Date(r.createdAt).toLocaleDateString()}</span>
        <button className="btn btn-ghost btn-sm icon-btn" aria-label={`Delete ${r.title}`} onClick={() => setDeleting(true)}><Icon name="trash" /></button>
      </div>
      {open && (
        <>
          <Markdown text={r.body} />
          <p className="subtle" style={{ fontSize: 12 }}>AI-written from your official statistics and notes · {r.model} · cost {money(r.usage.costUsd)}. Check it before sharing.</p>
        </>
      )}
      {deleting && <ConfirmModal title="Delete report?" body={`“${r.title}” will be deleted.`} confirmLabel="Delete" danger onConfirm={remove} onClose={() => setDeleting(false)} />}
    </article>
  );
}
