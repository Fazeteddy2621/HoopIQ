import type { GameSettings } from '@hoopiq/shared';

export interface User { id: string; email: string; displayName: string }
export interface Season { id: string; teamId: string; name: string; startDate: string | null; endDate: string | null; createdAt: string }
export interface Team {
  id: string; name: string; shortName: string | null; info: string | null; primaryColor: string | null;
  logoPath: string | null; settings: GameSettings; currentSeasonId: string | null; role: 'owner' | 'coach' | 'viewer';
}
export interface Player {
  id: string; teamId: string; firstName: string; lastName: string; jerseyNumber: string;
  position: string | null; heightCm: number | null; notes: string | null; photoPath: string | null;
  active: boolean; archivedAt: string | null; createdAt: string; updatedAt: string;
}
