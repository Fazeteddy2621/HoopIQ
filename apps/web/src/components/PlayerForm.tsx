import { useState, type FormEvent } from 'react';
import { POSITIONS, playerCreateSchema } from '@hoopiq/shared';
import type { Player } from '../lib/types.ts';
import { Modal } from './Modal.tsx';

export interface PlayerFormValues {
  firstName: string; lastName: string; jerseyNumber: string; position: string | null; heightCm: number | null; notes: string | null;
}

export function PlayerForm({ initial, title, onSubmit, onClose }: {
  initial?: Player; title: string; onSubmit: (v: PlayerFormValues) => Promise<void>; onClose: () => void;
}) {
  const [v, setV] = useState({
    firstName: initial?.firstName ?? '', lastName: initial?.lastName ?? '', jerseyNumber: initial?.jerseyNumber ?? '',
    position: initial?.position ?? '', height: initial?.heightCm ? String(initial.heightCm) : '', notes: initial?.notes ?? '',
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    const values = {
      firstName: v.firstName, lastName: v.lastName, jerseyNumber: v.jerseyNumber.trim(),
      position: v.position || null, heightCm: v.height ? Number(v.height) : null, notes: v.notes.trim() || null,
    };
    const check = playerCreateSchema.safeParse(values);
    if (!check.success) {
      const i = check.error.issues[0];
      setError(`${i?.path.join('.') ?? ''}: ${i?.message ?? 'Invalid'}`.replace(/^: /, ''));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(values);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
      setBusy(false);
    }
  }

  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit} noValidate>
        <div className="form-grid">
          <div className="field"><label htmlFor="pf-first">First name</label><input id="pf-first" className="input" value={v.firstName} onChange={set('firstName')} autoComplete="off" required /></div>
          <div className="field"><label htmlFor="pf-last">Last name</label><input id="pf-last" className="input" value={v.lastName} onChange={set('lastName')} autoComplete="off" required /></div>
          <div className="field"><label htmlFor="pf-num">Jersey #</label><input id="pf-num" className="input" inputMode="numeric" maxLength={2} value={v.jerseyNumber} onChange={set('jerseyNumber')} required /></div>
          <div className="field"><label htmlFor="pf-pos">Position</label>
            <select id="pf-pos" className="input" value={v.position} onChange={set('position')}>
              <option value="">—</option>
              {POSITIONS.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </div>
          <div className="field"><label htmlFor="pf-height">Height (cm)</label><input id="pf-height" className="input" inputMode="numeric" value={v.height} onChange={set('height')} placeholder="Optional" /></div>
          <div className="field full"><label htmlFor="pf-notes">Notes</label><textarea id="pf-notes" className="input" value={v.notes} onChange={set('notes')} placeholder="Optional" /></div>
        </div>
        {error && <div className="alert alert-error" style={{ marginTop: 14 }} role="alert">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save player'}</button>
        </div>
      </form>
    </Modal>
  );
}
