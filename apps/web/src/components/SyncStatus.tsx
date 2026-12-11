import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../lib/db.ts';
import { useSyncState, flush, pullGame } from '../lib/sync.ts';
import { retryRejected, discardRejected } from '../lib/gameStore.ts';
import { useToast } from '../lib/toast.tsx';
import { errorMessage, ApiError } from '../lib/api.ts';
import { Modal } from './Modal.tsx';

const OP_LABEL: Record<string, string> = {
  'game.create': 'Create game', 'game.meta': 'Edit game details', 'game.state': 'Clock / game status', 'game.roster': 'Add player to game',
  'game.minutes': 'Minutes correction', 'event.record': 'Statistic', 'event.void': 'Undo / correction', 'note.create': 'Note',
};

/** Compact sync indicator. Click to see queued and rejected changes. */
export function SyncStatus({ compact = false }: { compact?: boolean }) {
  const s = useSyncState();
  const [open, setOpen] = useState(false);
  let label: string, tone: string;
  if (s.rejected > 0) { label = `${s.rejected} need${s.rejected === 1 ? 's' : ''} attention`; tone = 'danger'; }
  else if (!s.online) { label = s.pending ? `Offline · ${s.pending} saved on device` : 'Offline'; tone = 'warn'; }
  else if (s.pending > 0 || s.syncing) { label = s.pending ? `Syncing ${s.pending}…` : 'Syncing…'; tone = 'accent'; }
  else { label = 'All changes synced'; tone = 'ok'; }
  return (
    <>
      <button type="button" className={`sync-pill sync-${tone}`} onClick={() => setOpen(true)} aria-label={`Sync status: ${label}`} data-testid="sync-status">
        <span className="sync-dot" />
        {compact ? (tone === 'ok' ? 'Synced' : label) : label}
      </button>
      {open && <SyncDetails onClose={() => setOpen(false)} />}
    </>
  );
}

function SyncDetails({ onClose }: { onClose: () => void }) {
  const s = useSyncState();
  const toast = useToast();
  const items = useLiveQuery(() => db.outbox.orderBy('seq').toArray(), [], []);
  const rejected = items.filter((i) => i.status === 'rejected');
  const pending = items.length - rejected.length;

  return (
    <Modal title="Sync" onClose={onClose}>
      <dl className="kv" style={{ marginBottom: 16 }}>
        <dt>Connection</dt><dd>{s.online ? 'Online' : 'Offline — changes are saved on this device'}</dd>
        <dt>Waiting to sync</dt><dd>{pending}</dd>
        <dt>Last synced</dt><dd>{s.lastSyncedAt ? new Date(s.lastSyncedAt).toLocaleTimeString() : '—'}</dd>
        {s.lastError && <><dt>Last error</dt><dd>{s.lastError}</dd></>}
      </dl>
      {rejected.length > 0 && (
        <>
          <h3 style={{ marginBottom: 8 }}>Changes the server didn't accept</h3>
          <p className="subtle" style={{ marginTop: 0 }}>Later changes to the same game are paused until each of these is resolved, so nothing is applied out of order.</p>
          <div className="list">
            {rejected.map((r) => (
              <div key={r.seq} className="list-row" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
                <div style={{ flex: 1, minWidth: 200 }}>
                  <div style={{ fontWeight: 600 }}>{OP_LABEL[r.op.kind] ?? r.op.kind}</div>
                  <div className="subtle">{r.message}</div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {r.code === 'game_final' && (
                    <button className="btn btn-sm btn-primary" onClick={() => retryRejected(r.seq!, { confirmFinal: true })}>Apply to final game</button>
                  )}
                  <button className="btn btn-sm btn-danger" onClick={async () => {
                    const gameId = await discardRejected(r.seq!);
                    if (gameId) {
                      try {
                        await pullGame(gameId, { replace: true });
                      } catch (e) {
                        if (e instanceof ApiError && e.status === 404) {
                          // The game never reached the server: remove the device-only copy.
                          await db.transaction('rw', db.games, db.events, db.notes, async () => {
                            await db.events.where('gameId').equals(gameId).delete();
                            await db.notes.where('gameId').equals(gameId).delete();
                            await db.games.delete(gameId);
                          });
                        } else toast(errorMessage(e), 'error');
                      }
                    }
                    toast('Change discarded; game reloaded from the server');
                  }}>Discard</button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
      <div className="modal-actions">
        <button className="btn btn-ghost" onClick={() => void flush()} disabled={!pending}>Sync now</button>
        <button className="btn btn-primary" onClick={onClose}>Done</button>
      </div>
    </Modal>
  );
}
