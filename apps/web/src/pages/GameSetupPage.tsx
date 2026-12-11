import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { gameSettingsSchema } from '@hoopiq/shared';
import { cachedGet } from '../lib/api.ts';
import { useTeam } from '../lib/session.tsx';
import { createGame } from '../lib/gameStore.ts';
import type { Player } from '../lib/types.ts';
import { Icon } from '../components/Icon.tsx';

const localDateTime = () => {
  const d = new Date(); d.setSeconds(0, 0);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

export function GameSetupPage() {
  const { team, season } = useTeam();
  const navigate = useNavigate();
  const playersQ = useQuery({
    queryKey: ['players', team?.id, 'exclude'], enabled: !!team,
    queryFn: () => cachedGet<{ players: Player[] }>(`/teams/${team!.id}/players`).then((r) => r.players),
  });
  const players = playersQ.data ?? [];
  const [form, setForm] = useState({ opponent: '', when: localDateTime(), location: '', homeAway: 'home' as 'home' | 'away' | 'neutral', info: '' });
  const [fmt, setFmt] = useState(() => ({
    periods: String(team?.settings.periods ?? 4), periodMinutes: String(team?.settings.periodMinutes ?? 8),
    overtimeMinutes: String(team?.settings.overtimeMinutes ?? 4), foulLimit: String(team?.settings.foulLimit ?? 5),
  }));
  const [inGame, setInGame] = useState<Set<string>>(new Set());
  const [starters, setStarters] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { if (playersQ.data) setInGame(new Set(playersQ.data.map((p) => p.id))); }, [playersQ.data]);

  if (!team) return null;
  if (!season) return <div className="page"><div className="alert alert-error">Create a season in Settings first.</div></div>;

  const toggle = (set: Set<string>, id: string) => { const n = new Set(set); if (n.has(id)) n.delete(id); else n.add(id); return n; };

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!form.opponent.trim()) return setError('Enter the opponent.');
    if (starters.size > 5) return setError('Choose at most 5 starters.');
    const settings = gameSettingsSchema.safeParse({ periods: Number(fmt.periods), periodMinutes: Number(fmt.periodMinutes), overtimeMinutes: Number(fmt.overtimeMinutes), foulLimit: Number(fmt.foulLimit) });
    if (!settings.success) return setError('Check the game format values.');
    const chosen = players.filter((p) => inGame.has(p.id));
    if (!chosen.length) return setError('Select at least one player.');
    setBusy(true);
    try {
      const id = await createGame({
        teamId: team!.id, seasonId: season!.id, opponent: form.opponent.trim(), scheduledAt: new Date(form.when).toISOString(),
        location: form.location.trim() || null, homeAway: form.homeAway, info: form.info.trim() || null, settings: settings.data,
        roster: chosen.map((p) => ({ playerId: p.id, starter: starters.has(p.id), jerseyNumber: p.jerseyNumber })),
        rosterInfo: chosen.map((p) => ({ playerId: p.id, starter: starters.has(p.id), jerseyNumber: p.jerseyNumber, firstName: p.firstName, lastName: p.lastName, position: p.position, minutesOverrideMs: null })),
      });
      navigate(`/games/${id}/live`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the game');
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <Link to="/games" className="subtle" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginBottom: 16 }}><Icon name="back" size={16} />Games</Link>
      <div className="page-head"><div><div className="eyebrow">{season.name}</div><h1>New game</h1></div></div>
      <form onSubmit={submit} className="grid" style={{ gap: 16 }}>
        <section className="card">
          <div className="form-grid">
            <div className="field full"><label htmlFor="g-opp">Opponent</label><input id="g-opp" className="input" value={form.opponent} onChange={(e) => setForm({ ...form, opponent: e.target.value })} autoComplete="off" /></div>
            <div className="field"><label htmlFor="g-when">Date & time</label><input id="g-when" type="datetime-local" className="input" value={form.when} onChange={(e) => setForm({ ...form, when: e.target.value })} /></div>
            <div className="field"><label htmlFor="g-ha">Home / away</label>
              <select id="g-ha" className="input" value={form.homeAway} onChange={(e) => setForm({ ...form, homeAway: e.target.value as typeof form.homeAway })}>
                <option value="home">Home</option><option value="away">Away</option><option value="neutral">Neutral</option>
              </select></div>
            <div className="field full"><label htmlFor="g-loc">Location</label><input id="g-loc" className="input" value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} placeholder="Optional" /></div>
            <div className="field"><label htmlFor="g-periods">Format</label>
              <select id="g-periods" className="input" value={fmt.periods} onChange={(e) => setFmt({ ...fmt, periods: e.target.value })}><option value="4">4 quarters</option><option value="2">2 halves</option></select></div>
            <div className="field"><label htmlFor="g-plen">Minutes per period</label><input id="g-plen" className="input" inputMode="decimal" value={fmt.periodMinutes} onChange={(e) => setFmt({ ...fmt, periodMinutes: e.target.value })} /></div>
            <div className="field"><label htmlFor="g-ot">Overtime minutes</label><input id="g-ot" className="input" inputMode="decimal" value={fmt.overtimeMinutes} onChange={(e) => setFmt({ ...fmt, overtimeMinutes: e.target.value })} /></div>
            <div className="field"><label htmlFor="g-fl">Foul-out limit</label><input id="g-fl" className="input" inputMode="numeric" value={fmt.foulLimit} onChange={(e) => setFmt({ ...fmt, foulLimit: e.target.value })} /></div>
            <div className="field full"><label htmlFor="g-info">Additional information</label><textarea id="g-info" className="input" value={form.info} onChange={(e) => setForm({ ...form, info: e.target.value })} placeholder="Optional" /></div>
          </div>
        </section>
        <section className="card">
          <div className="card-head"><h2>Players</h2><span className="subtle">{inGame.size} playing · {starters.size}/5 starters</span></div>
          <p className="subtle" style={{ marginTop: 0 }}>Tap a player to include or exclude them. Tap <b>Start</b> to put them in the starting lineup.</p>
          {playersQ.isPending ? <p className="muted">Loading roster…</p> : players.length === 0 ? (
            <div className="empty"><h3>No players</h3><Link to="/roster?add=1" className="btn btn-primary">Add players</Link></div>
          ) : (
            <div className="pick-grid">
              {players.map((p) => (
                <div key={p.id} className="pick" role="button" tabIndex={0} aria-pressed={inGame.has(p.id)} aria-label={`#${p.jerseyNumber} ${p.firstName} ${p.lastName}`}
                  onClick={() => { setInGame(toggle(inGame, p.id)); if (inGame.has(p.id)) setStarters((s) => { const n = new Set(s); n.delete(p.id); return n; }); }}
                  onKeyDown={(e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); setInGame(toggle(inGame, p.id)); } }}>
                  <div className="avatar">{p.jerseyNumber}</div>
                  <div><div style={{ fontWeight: 600 }}>{p.firstName} {p.lastName}</div><div className="subtle">{p.position ?? '—'}</div></div>
                  <button type="button" className="star" aria-pressed={starters.has(p.id)} aria-label={`Starter #${p.jerseyNumber}`}
                    disabled={!inGame.has(p.id) || (!starters.has(p.id) && starters.size >= 5)}
                    onClick={(e) => { e.stopPropagation(); setStarters(toggle(starters, p.id)); }}>Start</button>
                </div>
              ))}
            </div>
          )}
        </section>
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
          <Link to="/games" className="btn btn-ghost">Cancel</Link>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Creating…' : 'Create game & open tracker'}</button>
        </div>
      </form>
    </div>
  );
}
