import { useCallback, useState } from 'react';
import { Alert } from './components/ui/index.ts';
import { Header } from './components/layout/Header.tsx';
import { Notices } from './components/layout/Notices.tsx';
import { Sidebar } from './components/layout/Sidebar.tsx';
import { WorkspaceProvider } from './context/WorkspaceContext.tsx';
import { BoardView } from './features/board/BoardView.tsx';
import { DecisionsView } from './features/decisions/DecisionsView.tsx';
import { OnboardingWizard } from './features/onboarding/OnboardingWizard.tsx';
import { ProjectsView } from './features/projects/ProjectsView.tsx';
import { ProfileDialog } from './features/profile/ProfileDialog.tsx';
import { RunsView } from './features/runs/RunsView.tsx';
import { SettingsView } from './features/settings/SettingsView.tsx';
import { TicketView } from './features/tickets/TicketView.tsx';
import { useTicketSession } from './features/tickets/useTicketSession.ts';
import { deriveLocation, readLocation } from './hooks/useLocationState.ts';
import { useProviders } from './hooks/useProviders.ts';
import { useExpandedRun, useRunEvents } from './hooks/useRunConsole.ts';
import { useSettingsSession } from './hooks/useSettingsSession.ts';
import { useWorkspaceData } from './hooks/useWorkspaceData.ts';
import { useCanonicalUrl } from './hooks/useCanonicalUrl.ts';
import { api } from './services/client.ts';
import { emptyProject, emptyTicket } from './lib/drafts.ts';
import { routeHash, type View } from './lib/navigation.ts';
import type { ProjectDraft } from './services/types.ts';

/** Composition root: URL, workspace data and the ticket dialog, handed to the views. */
export function App() {
  const [location, setLocation] = useState(readLocation);
  const { hash, selected, selectedRun, invalid, view, requested, tab, queue, job } = deriveLocation(location);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [projectDraft, setProjectDraft] = useState<ProjectDraft | null>(null);
  const [editingProfile, setEditingProfile] = useState(false);
  const [dismissedProfileSetup, setDismissedProfileSetup] = useState(false);

  const runEvents = useRunEvents(selectedRun);
  const { state, setState, loaded, refresh } = useWorkspaceData({
    selectedRun, onRunEvent: runEvents.appendLive, onError: setError
  });
  const { expandedRun, reset: resetExpandedRun } = useExpandedRun(selectedRun, state.runs, loaded, setError);
  const settingsSession = useSettingsSession(setError);
  const setupOpen = loaded && state.onboarding?.status === 'pending';
  const { providers, setProviders } = useProviders(setupOpen || view === 'settings' || view === 'projects', settingsSession.login?.status === 'complete', setError);

  const ticket = state.tickets.find(t => t.id === selected);
  const defaultProject = state.projects[0]?.id ?? 0;
  const projectId = (location.origin === null ? ticket?.project_id : undefined)
    ?? state.projects.find(p => p.id === requested)?.id ?? defaultProject;
  const project = state.projects.find(p => p.id === projectId);
  const goTo = (next: View, id: number | string = 0, targetProject = projectId) => { window.location.hash = routeHash(next, targetProject, id); };

  const session = useTicketSession({
    location, setLocation, selected, ticket, projectId, defaultProject, refresh, setError, setNotice,
    onLeave: useCallback(() => { runEvents.reset(); resetExpandedRun(); setError(''); }, [])
  });
  useCanonicalUrl({ loaded, invalid, hash, selected, ticket, requested, projectId, ticketProject: session.ticketProject, view, selectedRun, tab, queue, job, setLocation });

  const workspace = { state, setState, refresh, projectId, project, providers, setProviders, act: session.act, setError, goTo };

  return <WorkspaceProvider value={workspace}>
    <div className="app">
      <Sidebar view={view} projectId={projectId} settingsTab={tab} />
      <main>
        <Header view={view} projects={state.projects} projectId={projectId}
          onSelectProject={id => goTo('board', 0, id)}
          profile={state.profile} notifications={state.notifications} tickets={state.tickets} onResolveRun={id => api.resolveRunNotification(id).then(refresh).catch(e => setError(String(e)))}
          onEditProfile={() => setEditingProfile(true)} onOpenTicket={session.showTicket} />
        {loaded && requested > 0 && !selected && requested !== projectId && <Alert kind="warning">Project unavailable. Showing the default workspace.</Alert>}
        {invalid && <Alert kind="warning">Unknown link. Showing the board.</Alert>}
        <Notices pinned={view === 'settings'} error={error} notice={notice} onDismissError={() => setError('')} onDismissNotice={() => setNotice('')} />
        {view === 'board' && <BoardView
          ticketOpen={!!selected} draft={session.draft} setDraft={session.setDraft}
          saving={session.saving} ticketError={session.dialogError}
          onNewTicket={() => { session.setDialogError(''); session.setDraft(emptyTicket(projectId)); goTo('board'); }}
          onNewProject={() => { setProjectDraft(emptyProject()); goTo('projects'); }}
          onOpenTicket={session.showTicket} onSaveTicket={session.saveTicket} />}
        {view === 'projects' && <ProjectsView draft={projectDraft} setDraft={setProjectDraft} />}
        {selected > 0 && <TicketView id={selected} loaded={loaded} session={session} />}
        {view === 'runs' && <RunsView queue={queue} expandedRun={expandedRun} events={runEvents.events} placeholder={runEvents.placeholder} />}
        {view === 'decisions' && <DecisionsView onOpenTicket={session.showTicket} />}
        {view === 'settings' && <SettingsView tab={tab} job={job} session={settingsSession} />}
        {setupOpen && <OnboardingWizard session={settingsSession} />}
        {loaded && !setupOpen && (editingProfile || (state.profile === null && !dismissedProfileSetup)) && <ProfileDialog profile={state.profile}
          onClose={() => {
            setDismissedProfileSetup(true);
            setEditingProfile(false);
          }} onSave={profile => {
            setState(current => ({ ...current, profile }));
            void refresh();
          }} />}
      </main>
    </div>
  </WorkspaceProvider>;
}
