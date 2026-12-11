import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api.ts';
import { useSession, useTeam } from '../lib/session.tsx';
import type { Team } from '../lib/types.ts';
import { LogoMark } from '../components/Logo.tsx';

const thisSeason = () => {
  const d = new Date();
  const y = d.getMonth() >= 6 ? d.getFullYear() : d.getFullYear() - 1;
  return `${y}–${String(y + 1).slice(2)}`;
};

export function CreateTeamPage({ onDone, onCancel }: { onDone?: () => void; onCancel?: () => void }) {
  const qc = useQueryClient();
  const { selectTeam, teams } = useTeam();
  const { logout } = useSession();
  const [form, setForm] = useState({ name: '', seasonName: thisSeason(), periods: '4', periodMinutes: '8' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ team: Team }>('/teams', {
        body: {
          name: form.name, seasonName: form.seasonName,
          settings: { periods: Number(form.periods), periodMinutes: Number(form.periodMinutes), overtimeMinutes: 4, foulLimit: 5 },
        },
      });
      await qc.invalidateQueries({ queryKey: ['teams'] });
      selectTeam(r.team.id);
      onDone?.();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <div className="auth-wrap">
      <div className="auth-card">
        <div className="auth-logo">
          <LogoMark size={48} />
          <h1>{teams.length ? 'Add a team' : 'Set up your team'}</h1>
          <p className="muted" style={{ margin: 0 }}>You can add more teams and seasons later.</p>
        </div>
        <form className="card" onSubmit={submit} style={{ display: 'grid', gap: 14 }}>
          <div className="field"><label htmlFor="tname">Team name</label>
            <input id="tname" className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></div>
          <div className="field"><label htmlFor="season">Season</label>
            <input id="season" className="input" value={form.seasonName} onChange={(e) => setForm({ ...form, seasonName: e.target.value })} required /></div>
          <div className="form-grid">
            <div className="field"><label htmlFor="periods">Game format</label>
              <select id="periods" className="input" value={form.periods} onChange={(e) => setForm({ ...form, periods: e.target.value })}>
                <option value="4">4 quarters</option><option value="2">2 halves</option>
              </select></div>
            <div className="field"><label htmlFor="plen">Minutes per period</label>
              <input id="plen" className="input" inputMode="numeric" value={form.periodMinutes} onChange={(e) => setForm({ ...form, periodMinutes: e.target.value })} /></div>
          </div>
          {error && <div className="alert alert-error" role="alert">{error}</div>}
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Creating…' : 'Create team'}</button>
          {onCancel ? <button type="button" className="btn btn-ghost" onClick={onCancel}>Cancel</button>
            : !teams.length && <button type="button" className="btn btn-ghost" onClick={logout}>Sign out</button>}
        </form>
      </div>
    </div>
  );
}
