import { Route, Routes, Link, useLocation } from 'react-router';
import { useSession, useTeam, TeamProvider } from './lib/session.tsx';
import { AppShell } from './components/AppShell.tsx';
import { LogoMark } from './components/Logo.tsx';
import { AuthPage } from './pages/AuthPage.tsx';
import { CreateTeamPage } from './pages/CreateTeamPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { RosterPage } from './pages/RosterPage.tsx';
import { PlayerPage } from './pages/PlayerPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { GamesPage } from './pages/GamesPage.tsx';
import { GameSetupPage } from './pages/GameSetupPage.tsx';
import { GamePage } from './pages/GamePage.tsx';
import { LiveGamePage } from './pages/LiveGamePage.tsx';
import { LiveRedirect } from './pages/LiveRedirect.tsx';
import { useSyncEngine } from './lib/sync.ts';
import { StatsPage } from './pages/StatsPage.tsx';
import { NotesPage } from './pages/NotesPage.tsx';
import { MorePage } from './pages/MorePage.tsx';
import { HoopIQPage, UploadPage, ProcessingPage } from './pages/HoopIQPages.tsx';
import { VideoPage } from './pages/VideoPage.tsx';
import { HighlightsPage, ReelEditorPage } from './pages/HighlightsPages.tsx';
import { AssistantPage } from './pages/AssistantPage.tsx';
import { AboutPage } from './pages/AboutPage.tsx';
import { FolderPage } from './pages/FolderPage.tsx';
import { SharePage } from './pages/SharePage.tsx';
import { useAiStatus } from './lib/ai.ts';
import { UploadProvider } from './lib/uploads.tsx';
import { SeasonReportPage, PlayerReportPage, GameReportPage } from './pages/ReportPages.tsx';

const Boot = () => <div className="boot" aria-label="Loading"><LogoMark size={56} /></div>;

function TeamGate() {
  const { team, teams, loading } = useTeam();
  if (loading) return <Boot />;
  if (!teams.length || !team) return <CreateTeamPage />;
  return (
    <Routes>
      {/* The live tracker is full-screen (no sidebar) for maximum space on iPad. */}
      <Route path="games/:id/live" element={<LiveGamePage />} />
      {/* Printable reports: no app chrome. */}
      <Route path="reports/season" element={<SeasonReportPage />} />
      <Route path="reports/player/:id" element={<PlayerReportPage />} />
      <Route path="reports/game/:id" element={<GameReportPage />} />
      <Route path="reports/game/:id/player/:playerId" element={<GameReportPage />} />
      <Route element={<AppShell />}>
        <Route path="live" element={<LiveRedirect />} />
        <Route path="games" element={<GamesPage />} />
        <Route path="games/new" element={<GameSetupPage />} />
        <Route path="games/:id" element={<GamePage />} />
        <Route index element={<DashboardPage />} />
        <Route path="roster" element={<RosterPage />} />
        <Route path="players/:id" element={<PlayerPage />} />
        <Route path="settings" element={<SettingsPage key={team.id} />} />
        <Route path="stats" element={<StatsPage />} />
        <Route path="notes" element={<NotesPage />} />
        <Route path="more" element={<MorePage />} />
        <Route path="about" element={<AboutPage />} />
        <Route path="hoopiq" element={<HoopIQPage />} />
        <Route path="hoopiq/upload" element={<UploadPage />} />
        <Route path="hoopiq/processing" element={<ProcessingPage />} />
        <Route path="hoopiq/videos/:id" element={<VideoPage />} />
        <Route path="hoopiq/highlights" element={<HighlightsPage />} />
        <Route path="hoopiq/highlights/:id" element={<ReelEditorPage />} />
        <Route path="hoopiq/folders/:id" element={<FolderPage />} />
        <Route path="hoopiq/assistant" element={<AiOnly><AssistantPage /></AiOnly>} />
        <Route path="*" element={<div className="page empty"><h3>Page not found</h3><Link to="/">Go to dashboard</Link></div>} />
      </Route>
    </Routes>
  );
}

export function App() {
  // Share links are public: they open without signing in and without the app around them.
  if (useLocation().pathname.startsWith('/s/')) return <Routes><Route path="/s/:token" element={<SharePage />} /></Routes>;
  return <SignedInApp />;
}

function SignedInApp() {
  const { user, loading } = useSession();
  useSyncEngine(!!user);
  if (loading) return <Boot />;
  if (!user) return <AuthPage />;
  // Uploads live above the routes so they continue while the coach navigates.
  return <TeamProvider key={user.id}><UploadProvider><TeamGate /></UploadProvider></TeamProvider>;
}

/** AI screens exist only when the server switches AI features on (AI_FEATURES=on). */
function AiOnly({ children }: { children: React.ReactNode }) {
  const status = useAiStatus();
  if (status.isPending) return <div className="page"><p className="muted">Loading…</p></div>;
  if (!status.data?.enabled) return <div className="page empty"><h3>Page not found</h3><Link to="/">Go to dashboard</Link></div>;
  return <>{children}</>;
}
