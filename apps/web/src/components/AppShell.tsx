import { NavLink, Outlet } from 'react-router';
import { Icon, type IconName } from './Icon.tsx';
import { Brand } from './Logo.tsx';
import { useTeam } from '../lib/session.tsx';

/**
 * Primary navigation. Sections are added here as each build phase delivers
 * working functionality — the app never shows inert placeholder pages.
 * Planned: Live Game, Games, Statistics, Notes (Phases 2–3), HoopIQ (Phase 4+).
 */
export const NAV: { to: string; label: string; icon: IconName; mobile: boolean }[] = [
  { to: '/', label: 'Dashboard', icon: 'dashboard', mobile: true },
  { to: '/roster', label: 'Roster', icon: 'roster', mobile: true },
  { to: '/settings', label: 'Settings', icon: 'settings', mobile: true },
];

export function AppShell() {
  const { team, season } = useTeam();
  return (
    <div className="shell">
      <aside className="sidebar" aria-label="Sidebar">
        <Brand />
        <nav className="nav">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.to === '/'}>
              <Icon name={n.icon} />
              {n.label}
            </NavLink>
          ))}
        </nav>
        {team && (
          <div className="sidebar-foot team-chip">
            <div className="avatar" style={{ width: 34, height: 34, fontSize: 13 }}>{(team.shortName ?? team.name).slice(0, 2).toUpperCase()}</div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{team.name}</div>
              <div className="subtle">{season?.name ?? 'No season'}</div>
            </div>
          </div>
        )}
      </aside>
      <main className="main">
        <Outlet />
      </main>
      <nav className="bottom-nav" aria-label="Main navigation">
        {NAV.filter((n) => n.mobile).map((n) => (
          <NavLink key={n.to} to={n.to} end={n.to === '/'}>
            <Icon name={n.icon} />
            {n.label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
