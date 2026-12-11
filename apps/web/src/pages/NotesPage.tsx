import { useEffect, useMemo, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { NOTE_CATEGORIES, NOTE_CATEGORY_LABELS, notesCsv, type NoteCreate } from '@hoopiq/shared';
import { api, cachedGet, errorMessage } from '../lib/api.ts';
import { useTeam } from '../lib/session.tsx';
import { useToast } from '../lib/toast.tsx';
import type { Player } from '../lib/types.ts';
import { downloadCsv, fileSafe, shortDate } from '../lib/stats.ts';
import { useGamesList } from './GamesPage.tsx';
import { NoteList, NoteModal, usePendingNotes, pendingToListed, type ServerNote, type Option } from '../components/Notes.tsx';
import { Icon } from '../components/Icon.tsx';

type Filters = { q: string; category: string; playerId: string; gameId: string; from: string; to: string };
const EMPTY: Filters = { q: '', category: '', playerId: '', gameId: '', from: '', to: '' };
const PAGE = 50;

export function usePlayerOptions(teamId: string | undefined) {
  const q = useQuery({
    queryKey: ['players', teamId, 'all'],
    enabled: !!teamId,
    queryFn: () => cachedGet<{ players: Player[] }>(`/teams/${teamId}/players?archived=include`).then((r) => r.players),
  });
  return useMemo<Option[]>(() => (q.data ?? [])
    .slice().sort((a, b) => Number(!!a.archivedAt) - Number(!!b.archivedAt) || a.lastName.localeCompare(b.lastName))
    .map((p) => ({ id: p.id, label: `#${p.jerseyNumber} ${p.firstName} ${p.lastName}${p.archivedAt ? ' (archived)' : ''}` })), [q.data]);
}
export function useGameOptions(teamId: string | undefined) {
  const { games } = useGamesList(teamId, undefined);
  return useMemo<Option[]>(() => games.map((g) => ({ id: g.id, label: `${shortDate(g.scheduledAt)} ${g.homeAway === 'away' ? '@' : 'vs'} ${g.opponent}` })), [games]);
}

function qs(f: Filters, offset: number, limit = PAGE) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v) p.set(k, v);
  p.set('limit', String(limit));
  p.set('offset', String(offset));
  return p.toString();
}

/** Does a not-yet-synced local note match the current filters? (Server does the same for synced notes.) */
function matches(n: NoteCreate, f: Filters) {
  if (f.q && !n.body.toLowerCase().includes(f.q.toLowerCase())) return false;
  if (f.category && n.category !== f.category) return false;
  if (f.playerId && n.playerId !== f.playerId) return false;
  if (f.gameId && n.gameId !== f.gameId) return false;
  if (f.from && n.noteDate < f.from) return false;
  if (f.to && n.noteDate > f.to) return false;
  return true;
}

export function NotesPage() {
  const { team } = useTeam();
  const toast = useToast();
  const [f, setF] = useState<Filters>(EMPTY);
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const players = usePlayerOptions(team?.id);
  const games = useGameOptions(team?.id);
  const pending = usePendingNotes(team?.id);

  // Debounce typing in the search box.
  useEffect(() => {
    const t = setTimeout(() => setF((x) => (x.q === search.trim() ? x : { ...x, q: search.trim() })), 300);
    return () => clearTimeout(t);
  }, [search]);

  const q = useInfiniteQuery({
    queryKey: ['notes', team?.id, f],
    enabled: !!team,
    initialPageParam: 0,
    queryFn: ({ pageParam }) => cachedGet<{ notes: ServerNote[]; more: boolean }>(`/teams/${team!.id}/notes?${qs(f, pageParam)}`),
    getNextPageParam: (last, all) => (last.more ? all.length * PAGE : undefined),
  });
  if (!team) return null;
  const canEdit = team.role !== 'viewer';
  const serverNotes = q.data?.pages.flatMap((p) => p.notes) ?? [];
  const serverIds = new Set(serverNotes.map((n) => n.id));
  const local = pending.filter((n) => !serverIds.has(n.id) && matches(n, f)).map((n) => pendingToListed(n, players, games));
  const notes = [...local, ...serverNotes];
  const filtered = Object.entries(f).some(([, v]) => v);
  const set = (k: keyof Filters) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));

  async function exportCsv() {
    try {
      const all: ServerNote[] = [];
      for (let offset = 0; ; offset += 200) {
        const r = await api<{ notes: ServerNote[]; more: boolean }>(`/teams/${team!.id}/notes?${qs(f, offset, 200)}`);
        all.push(...r.notes);
        if (!r.more) break;
      }
      downloadCsv(`${fileSafe(team!.name)}-notes.csv`, notesCsv(all.map((n) => ({
        noteDate: n.noteDate.slice(0, 10), category: NOTE_CATEGORY_LABELS[n.category], body: n.body,
        player: n.player ? `#${n.player.jerseyNumber} ${n.player.firstName} ${n.player.lastName}` : null,
        game: n.game ? `${n.game.scheduledAt.slice(0, 10)} ${n.game.homeAway === 'away' ? '@' : 'vs'} ${n.game.opponent}` : null,
      }))));
    } catch (e) { toast(errorMessage(e), 'error'); }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div><div className="eyebrow">{team.name}</div><h1>Notes</h1></div>
        <div className="toolbar">
          <button className="btn btn-ghost" onClick={exportCsv} disabled={!serverNotes.length}><Icon name="download" />CSV</button>
          {canEdit && <button className="btn btn-primary" onClick={() => setCreating(true)}><Icon name="plus" />New note</button>}
        </div>
      </div>

      <section className="card" style={{ marginBottom: 16 }}>
        <div className="toolbar">
          <input className="input" type="search" placeholder="Search notes…" aria-label="Search notes" value={search} onChange={(e) => setSearch(e.target.value)} style={{ flex: '1 1 220px' }} />
          <select className="input" aria-label="Category" value={f.category} onChange={set('category')}>
            <option value="">All categories</option>
            {NOTE_CATEGORIES.map((c) => <option key={c} value={c}>{NOTE_CATEGORY_LABELS[c]}</option>)}
          </select>
          <select className="input" aria-label="Player" value={f.playerId} onChange={set('playerId')}>
            <option value="">All players</option>
            {players.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
          <select className="input" aria-label="Game" value={f.gameId} onChange={set('gameId')}>
            <option value="">All games</option>
            {games.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
          </select>
          <input className="input" type="date" aria-label="From date" value={f.from} onChange={set('from')} />
          <input className="input" type="date" aria-label="To date" value={f.to} onChange={set('to')} />
          {filtered && <button className="btn btn-ghost btn-sm" onClick={() => { setF(EMPTY); setSearch(''); }}>Clear</button>}
        </div>
      </section>

      <section className="card">
        {q.isError && !notes.length ? <div className="alert alert-error">{errorMessage(q.error)}</div>
          : q.isPending ? <p className="muted" style={{ margin: 0 }}>Loading…</p>
          : !notes.length ? (
            <div className="empty" style={{ padding: 24 }}>
              <h3>{filtered ? 'No notes match' : 'No notes yet'}</h3>
              <p style={{ margin: 0 }}>{filtered ? 'Try a different search or clear the filters.' : 'Write coaching observations about the team, a player, or a game. Quick notes from the live tracker appear here too.'}</p>
            </div>
          ) : (
            <>
              <div className="subtle" style={{ marginBottom: 4 }}>{notes.length}{q.hasNextPage ? '+' : ''} note{notes.length === 1 ? '' : 's'}</div>
              <NoteList notes={notes} canEdit={canEdit} players={players} games={games} />
              {q.hasNextPage && <button className="btn btn-ghost" style={{ marginTop: 12 }} onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage}>{q.isFetchingNextPage ? 'Loading…' : 'Load more'}</button>}
            </>
          )}
      </section>

      {creating && <NoteModal teamId={team.id} players={players} games={games} defaults={f.playerId ? { playerId: f.playerId } : undefined} onClose={() => setCreating(false)} />}
    </div>
  );
}
