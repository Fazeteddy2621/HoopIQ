import { Route, Routes, Link } from 'react-router';
import { useSession, useTeam, TeamProvider } from './lib/session.tsx';
import { AppShell } from './components/AppShell.tsx';
import { LogoMark } from './components/Logo.tsx';
import { AuthPage } from './pages/AuthPage.tsx';
import { CreateTeamPage } from './pages/CreateTeamPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { RosterPage } from './pages/RosterPage.tsx';
import { PlayerPage } from './pages/PlayerPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';

const Boot = () => <div className="boot" aria-label="Loading"><LogoMark size={56} /></div>;

function TeamGate() {
  const { team, teams, loading } = useTeam();
  if (loading) return <Boot />;
  if (!teams.length || !team) return <CreateTeamPage />;
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<DashboardPage />} />
        <Route path="roster" element={<RosterPage />} />
        <Route path="players/:id" element={<PlayerPage />} />
        <Route path="settings" element={<SettingsPage key={team.id} />} />
        <Route path="*" element={<div className="page empty"><h3>Page not found</h3><Link to="/">Go to dashboard</Link></div>} />
      </Route>
    </Routes>
  );
}

export function App() {
  const { user, loading } = useSession();
  if (loading) return <Boot />;
  if (!user) return <AuthPage />;
  return <TeamProvider key={user.id}><TeamGate /></TeamProvider>;
}
