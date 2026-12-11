import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api.ts';
import { useSession, useTeam } from '../lib/session.tsx';
import { useToast } from '../lib/toast.tsx';
import { getTheme, setTheme, type Theme } from '../lib/theme.ts';
import { Icon } from '../components/Icon.tsx';
import { CreateTeamPage } from './CreateTeamPage.tsx';

export function SettingsPage() {
  const { user, logout } = useSession();
  const { team, teams, seasons, selectTeam } = useTeam();
  const qc = useQueryClient();
  const toast = useToast();
  const [theme, setThemeState] = useState<Theme>(getTheme());
  const [addingTeam, setAddingTeam] = useState(false);
  const [newSeason, setNewSeason] = useState('');
  const [form, setForm] = useState(() => ({
    name: team?.name ?? '', shortName: team?.shortName ?? '', info: team?.info ?? '',
    periods: String(team?.settings.periods ?? 4), periodMinutes: String(team?.settings.periodMinutes ?? 8),
    overtimeMinutes: String(team?.settings.overtimeMinutes ?? 4), foulLimit: String(team?.settings.foulLimit ?? 5),
  }));
  const invalidate = () => { qc.invalidateQueries({ queryKey: ['teams'] }); qc.invalidateQueries({ queryKey: ['team', team?.id] }); };

  const save = useMutation({
    mutationFn: () => api(`/teams/${team!.id}`, {
      method: 'PATCH',
      body: {
        name: form.name, shortName: form.shortName || null, info: form.info || null,
        settings: { periods: Number(form.periods), periodMinutes: Number(form.periodMinutes), overtimeMinutes: Number(form.overtimeMinutes), foulLimit: Number(form.foulLimit) },
      },
    }),
    onSuccess: () => { invalidate(); toast('Team settings saved'); },
    onError: (e) => toast(errorMessage(e), 'error'),
  });
  const addSeason = useMutation({
    mutationFn: () => api(`/teams/${team!.id}/seasons`, { body: { name: newSeason, makeCurrent: true } }),
    onSuccess: () => { invalidate(); setNewSeason(''); toast('Season added and set as current'); },
    onError: (e) => toast(errorMessage(e), 'error'),
  });
  const setCurrent = useMutation({
    mutationFn: (seasonId: string) => api(`/teams/${team!.id}/current-season`, { method: 'PUT', body: { seasonId } }),
    onSuccess: () => { invalidate(); toast('Current season changed'); },
    onError: (e) => toast(errorMessage(e), 'error'),
  });

  if (!team) return null;
  if (addingTeam) return <CreateTeamPage onDone={() => setAddingTeam(false)} onCancel={() => setAddingTeam(false)} />;
  const canEdit = team.role !== 'viewer';
  const f = (k: keyof typeof form) => ({ value: form[k], onChange: (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value }) });

  return (
    <div className="page">
      <div className="page-head"><div><div className="eyebrow">{team.name}</div><h1>Settings</h1></div></div>
      <div className="grid grid-2">
        <form className="card" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
          <div className="card-head"><h2>Team</h2></div>
          <fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0 }}>
            <div className="form-grid">
              <div className="field full"><label htmlFor="s-name">Team name</label><input id="s-name" className="input" {...f('name')} /></div>
              <div className="field"><label htmlFor="s-short">Short name</label><input id="s-short" className="input" maxLength={12} {...f('shortName')} placeholder="e.g. EAG" /></div>
              <div className="field"><label htmlFor="s-periods">Game format</label>
                <select id="s-periods" className="input" {...f('periods')}><option value="4">4 quarters</option><option value="2">2 halves</option></select></div>
              <div className="field"><label htmlFor="s-plen">Minutes per period</label><input id="s-plen" className="input" inputMode="decimal" {...f('periodMinutes')} /></div>
              <div className="field"><label htmlFor="s-ot">Overtime minutes</label><input id="s-ot" className="input" inputMode="decimal" {...f('overtimeMinutes')} /></div>
              <div className="field"><label htmlFor="s-fouls">Foul-out limit</label><input id="s-fouls" className="input" inputMode="numeric" {...f('foulLimit')} /></div>
              <div className="field full"><label htmlFor="s-info">Team information</label><textarea id="s-info" className="input" {...f('info')} /></div>
            </div>
            <p className="subtle">Changing the format applies to new games. Past games keep the settings they were played with.</p>
            <button className="btn btn-primary" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save team'}</button>
          </fieldset>
        </form>

        <div className="grid" style={{ alignContent: 'start' }}>
          <section className="card">
            <div className="card-head"><h2>Seasons</h2></div>
            <div className="list">
              {seasons.map((s) => (
                <div key={s.id} className="list-row">
                  <div style={{ flex: 1, fontWeight: 600 }}>{s.name}</div>
                  {s.id === team.currentSeasonId ? <span className="badge badge-accent">Current</span>
                    : canEdit && <button className="btn btn-sm btn-ghost" onClick={() => setCurrent.mutate(s.id)}>Make current</button>}
                </div>
              ))}
            </div>
            {canEdit && (
              <form style={{ display: 'flex', gap: 8, marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); if (newSeason.trim()) addSeason.mutate(); }}>
                <input className="input" placeholder="New season name" value={newSeason} onChange={(e) => setNewSeason(e.target.value)} aria-label="New season name" />
                <button className="btn" disabled={!newSeason.trim() || addSeason.isPending}>Add</button>
              </form>
            )}
          </section>

          <section className="card">
            <div className="card-head"><h2>Appearance</h2></div>
            <div className="segmented" role="group" aria-label="Theme">
              {(['dark', 'light'] as const).map((t) => (
                <button key={t} aria-pressed={theme === t} onClick={() => { setTheme(t); setThemeState(t); }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Icon name={t === 'dark' ? 'moon' : 'sun'} size={16} />{t === 'dark' ? 'Dark' : 'Light'}</span>
                </button>
              ))}
            </div>
          </section>

          <section className="card">
            <div className="card-head"><h2>Account</h2></div>
            <dl className="kv"><dt>Name</dt><dd>{user?.displayName}</dd><dt>Email</dt><dd>{user?.email}</dd></dl>
            {teams.length > 1 && (
              <div className="field" style={{ marginTop: 14 }}><label htmlFor="team-switch">Active team</label>
                <select id="team-switch" className="input" value={team.id} onChange={(e) => selectTeam(e.target.value)}>
                  {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select></div>
            )}
            <div style={{ display: 'flex', gap: 8, marginTop: 16, flexWrap: 'wrap' }}>
              <button className="btn btn-ghost" onClick={() => setAddingTeam(true)}><Icon name="plus" />Add team</button>
              <button className="btn btn-ghost" onClick={logout}><Icon name="logout" />Sign out</button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
