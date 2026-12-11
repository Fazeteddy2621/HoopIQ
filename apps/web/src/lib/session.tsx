import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, cachedGet } from './api.ts';
import { clearLocalData, db } from './db.ts';
import type { Team, User, Season } from './types.ts';

interface SessionValue {
  user: User | null;
  loading: boolean;
  setUser: (u: User | null) => void;
  logout: () => Promise<void>;
}
const SessionCtx = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const me = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return (await cachedGet<{ user: User }>('/auth/me')).user;
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    retry: 1,
    staleTime: Infinity,
  });
  const setUser = useCallback((u: User | null) => {
    qc.setQueryData(['me'], u);
    if (!u) qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
  }, [qc]);
  const logout = useCallback(async () => {
    const unsynced = await db.outbox.count();
    if (unsynced > 0 && !window.confirm(`${unsynced} change${unsynced === 1 ? '' : 's'} on this device ${unsynced === 1 ? "hasn't" : "haven't"} synced yet and will be lost if you sign out. Sign out anyway?`)) return;
    await api('/auth/logout', { method: 'POST' });
    await clearLocalData();
    localStorage.removeItem('hoopiq.team');
    setUser(null);
  }, [setUser]);
  const value = useMemo(() => ({ user: me.data ?? null, loading: me.isPending, setUser, logout }), [me.data, me.isPending, setUser, logout]);
  return <SessionCtx.Provider value={value}>{children}</SessionCtx.Provider>;
}

export function useSession() {
  const v = useContext(SessionCtx);
  if (!v) throw new Error('useSession outside SessionProvider');
  return v;
}

/** Teams the user belongs to, and which one is selected (persisted per device). */
interface TeamValue {
  teams: Team[];
  team: Team | null;
  seasons: Season[];
  season: Season | null;
  loading: boolean;
  selectTeam: (id: string) => void;
}
const TeamCtx = createContext<TeamValue | null>(null);

export function TeamProvider({ children }: { children: ReactNode }) {
  const [selected, setSelected] = useState<string | null>(() => localStorage.getItem('hoopiq.team'));
  const teamsQ = useQuery({ queryKey: ['teams'], queryFn: () => cachedGet<{ teams: Team[] }>('/teams').then((r) => r.teams) });
  const teams = teamsQ.data ?? [];
  const teamId = teams.find((t) => t.id === selected)?.id ?? teams[0]?.id ?? null;
  const detail = useQuery({
    queryKey: ['team', teamId],
    enabled: !!teamId,
    queryFn: () => cachedGet<{ team: Team; seasons: Season[] }>(`/teams/${teamId}`),
  });
  useEffect(() => { if (teamId) localStorage.setItem('hoopiq.team', teamId); }, [teamId]);
  const team = detail.data?.team ?? teams.find((t) => t.id === teamId) ?? null;
  const seasons = detail.data?.seasons ?? [];
  const value = useMemo<TeamValue>(() => ({
    teams, team, seasons,
    season: seasons.find((s) => s.id === team?.currentSeasonId) ?? null,
    loading: teamsQ.isPending || (!!teamId && detail.isPending),
    selectTeam: setSelected,
  }), [teams, team, seasons, teamsQ.isPending, teamId, detail.isPending]);
  return <TeamCtx.Provider value={value}>{children}</TeamCtx.Provider>;
}

export function useTeam() {
  const v = useContext(TeamCtx);
  if (!v) throw new Error('useTeam outside TeamProvider');
  return v;
}
