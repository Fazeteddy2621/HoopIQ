import { Link } from 'react-router';
import { NAV } from '../components/AppShell.tsx';
import { Icon } from '../components/Icon.tsx';
import { SyncStatus } from '../components/SyncStatus.tsx';
import { useTeam } from '../lib/session.tsx';

/** iPhone "More" menu: every section that doesn't fit in the bottom bar. */
export function MorePage() {
  const { team, season } = useTeam();
  return (
    <div className="page">
      <div className="page-head"><div><div className="eyebrow">{team?.name} · {season?.name ?? 'No season'}</div><h1>More</h1></div><SyncStatus /></div>
      <nav className="card more-list" aria-label="More sections">
        {NAV.filter((n) => !n.mobile).map((n) => (
          <Link key={n.to} to={n.to}><Icon name={n.icon} />{n.label}<span style={{ marginLeft: 'auto' }}><Icon name="chevron" size={18} /></span></Link>
        ))}
      </nav>
    </div>
  );
}
