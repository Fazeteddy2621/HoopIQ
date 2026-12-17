import { NavLink, Outlet, useLocation } from 'react-router';
import { Icon, type IconName } from './Icon.tsx';
import { Brand } from './Logo.tsx';
import { useTeam } from '../lib/session.tsx';
import { SyncStatus } from './SyncStatus.tsx';

/**
 * Primary navigation. Sections are added here as each build phase delivers
 * working functionality — the app never shows inert placeholder pages.
 * On iPhone the bottom bar holds the most-used sections and
 * the rest live under "More".
 */
export const NAV: { to: string; label: string; icon: IconName; mobile: boolean }[] = [
  { to: '/', label: 'Dashboard', icon: 'dashboard', mobile: true },
  { to: '/roster', label: 'Roster', icon: 'roster', mobile: false },
  { to: '/live', label: 'Live Game', icon: 'live', mobile: true },
  { to: '/games', label: 'Games', icon: 'games', mobile: true },
  { to: '/stats', label: 'Statistics', icon: 'stats', mobile: true },
  { to: '/notes', label: 'Notes', icon: 'notes', mobile: false },
  { to: '/hoopiq', label: 'HoopIQ Video', icon: 'hoopiq', mobile: false },
  { to: '/settings', label: 'Settings', icon: 'settings', mobile: false },
  { to: '/about', label: 'About', icon: 'info', mobile: false },
];
const MOBILE_MORE = ['/roster', '/notes', '/settings', '/more', '/hoopiq'];

export function AppShell() {
  const { team, season } = useTeam();
  const { pathname } = useLocation();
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
        <div style={{ marginTop: 'auto', padding: '0 4px 12px' }}><SyncStatus /></div>
        {team && (
          <div className="sidebar-foot team-chip" style={{ marginTop: 0 }}>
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
            {n.to === '/stats' ? 'Stats' : n.to === '/' ? 'Home' : n.label}
          </NavLink>
        ))}
        <NavLink to="/more" className={() => (MOBILE_MORE.some((p) => pathname.startsWith(p)) || pathname.startsWith('/players') ? 'active' : '')}>
          <Icon name="more" />More
        </NavLink>
      </nav>
    </div>
  );
}
