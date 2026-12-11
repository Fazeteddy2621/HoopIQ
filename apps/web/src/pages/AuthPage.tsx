import { useState, type FormEvent } from 'react';
import { api, errorMessage } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';
import type { User } from '../lib/types.ts';
import { LogoMark } from '../components/Logo.tsx';

export function AuthPage() {
  const { setUser } = useSession();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [form, setForm] = useState({ email: '', password: '', displayName: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = mode === 'login' ? { email: form.email, password: form.password } : form;
      const r = await api<{ user: User }>(`/auth/${mode}`, { body });
      setUser(r.user);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-wrap">
      <div className="auth-card">
        <div className="auth-logo">
          <LogoMark size={64} />
          <div>
            <div className="brand-name">HoopIQ</div>
            <div className="brand-tag" style={{ marginTop: 8 }}>TRACK. ANALYZE. IMPROVE.</div>
          </div>
        </div>
        <form className="card" onSubmit={submit} style={{ display: 'grid', gap: 14 }}>
          <div className="segmented" style={{ justifySelf: 'center' }}>
            <button type="button" aria-pressed={mode === 'login'} onClick={() => setMode('login')}>Sign in</button>
            <button type="button" aria-pressed={mode === 'register'} onClick={() => setMode('register')}>Create account</button>
          </div>
          {mode === 'register' && (
            <div className="field"><label htmlFor="name">Your name</label>
              <input id="name" className="input" autoComplete="name" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} required /></div>
          )}
          <div className="field"><label htmlFor="email">Email</label>
            <input id="email" type="email" className="input" autoComplete="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></div>
          <div className="field"><label htmlFor="password">Password</label>
            <input id="password" type="password" className="input" autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required minLength={mode === 'register' ? 10 : 1} />
            {mode === 'register' && <span className="hint">At least 10 characters.</span>}
          </div>
          {error && <div className="alert alert-error" role="alert">{error}</div>}
          <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}</button>
        </form>
      </div>
    </div>
  );
}
