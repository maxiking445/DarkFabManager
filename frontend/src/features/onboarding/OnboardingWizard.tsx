import { useEffect, useState } from 'react';
import { api } from '../../services/client.ts';
import type { AgentDraft, Onboarding, ProjectDraft } from '../../services/types.ts';
import { Button, Dialog } from '../../components/ui/index.ts';
import { DialogErrorContext } from '../../components/ui/Dialog.tsx';
import { WorkspaceProvider, useWorkspace, type Act } from '../../context/WorkspaceContext.tsx';
import type { SettingsSession } from '../../hooks/useSettingsSession.ts';
import { emptyAgent, emptyProject } from '../../lib/drafts.ts';
import { AgentDialog } from '../settings/AgentDialog.tsx';
import { ProviderCards } from '../settings/ProviderCards.tsx';
import { ProjectForm } from '../projects/ProjectForm.tsx';
import { TeamStep } from './TeamStep.tsx';
import { hasAiProvider } from './team.ts';
import { useSaveOnboarding } from './useOnboarding.ts';

const TITLES: Record<Onboarding['step'], string> = {
  provider: 'Step 1 of 3: Connect a provider',
  project: 'Step 2 of 3: Create a project',
  team: 'Step 3 of 3: Your AI team'
};

/**
 * First-launch setup guide. It reuses the sign-in, project and agent flows of the app, so errors
 * and actions are routed into the guide, where they are visible above the page.
 */
export function OnboardingWizard({ session }: { session: SettingsSession }) {
  const workspace = useWorkspace();
  const [error, setError] = useState('');

  const act: Act = async (fn, _message, onError) => {
    try {
      setError('');
      await fn();
      await workspace.refresh();
    } catch (e) {
      if (onError) onError(e instanceof Error ? e.message : String(e));
      else setError(String(e));
    }
  };

  return <WorkspaceProvider value={{ ...workspace, act, setError }}>
    <DialogErrorContext.Provider value={error}>
      <Steps session={session} />
    </DialogErrorContext.Provider>
  </WorkspaceProvider>;
}

function Steps({ session }: { session: SettingsSession }) {
  const { state, providers, act, setError } = useWorkspace();
  const save = useSaveOnboarding();
  const [projectDraft, setProjectDraft] = useState<ProjectDraft | null>(null);
  const [agentDraft, setAgentDraft] = useState<AgentDraft | null>(null);
  const [creating, setCreating] = useState(false);
  const { step, skipped, project_id } = state.onboarding;
  // An error belongs to the step or form it came from.
  useEffect(() => setError(''), [step, !projectDraft, !agentDraft]);

  const without = (name: 'provider' | 'project') => skipped.filter(s => s !== name);
  const skip = (name: 'provider' | 'project', next: Onboarding['step']) => void save({ step: next, skipped: [...without(name), name] });

  const createProject = async () => {
    if (!projectDraft || creating) return;
    setCreating(true);
    await act(async () => {
      const { id } = await api.createProject(projectDraft as Parameters<typeof api.createProject>[0]) as { id: number };
      setProjectDraft(null);
      await save({ step: 'team', skipped: without('project'), project_id: id });
    });
    setCreating(false);
  };

  const actions = step === 'provider' ? <>
    <Button onClick={() => skip('provider', 'project')}>Skip provider setup</Button>
    <Button variant="primary" disabled={!hasAiProvider(providers)}
      onClick={() => void save({ step: 'project', skipped: without('provider') })}>Continue</Button>
  </> : step === 'project' ? <>
    <Button onClick={() => void save({ step: 'provider' })}>Back</Button>
    <Button onClick={() => skip('project', 'team')}>Skip project</Button>
    {state.projects.length > 0 && <Button onClick={() => void save({ step: 'team', skipped: without('project') })}>Continue</Button>}
    <Button variant="primary" onClick={() => setProjectDraft(emptyProject())}>Create project</Button>
  </> : <>
    <Button onClick={() => void save({ step: 'project' })}>Back</Button>
    <Button onClick={() => setAgentDraft(emptyAgent())}>Add agent</Button>
    <Button variant="primary" onClick={() => void save({ status: 'completed' })}>Finish setup</Button>
  </>;

  return <>
    <Dialog title={TITLES[step]} description="You can leave at any time and resume from Settings."
      dismissLabel="Explore the app" wide onDismiss={() => void save({ status: 'dismissed' })} actions={actions}>
      {step === 'provider' && <>
        <p>Sign in to Codex or Claude, or connect Ollama. GitHub sign-in is needed for GitHub projects.</p>
        <ProviderCards session={session} />
        <p className="muted">Ollama is configured outside DarkFab: it uses the server’s <code>OLLAMA_URL</code>, or
          http://127.0.0.1:11434 when unset. Start Ollama or set the variable and restart the server, then use Check availability to retry.</p>
      </>}
      {step === 'project' && <p>{state.projects.length === 0
        ? 'A project needs a GitHub repository or a local Git repository. This step is optional.'
        : `You already have ${state.projects.length === 1 ? 'a project' : `${state.projects.length} projects`}. Continue, create another one, or skip this step.`}</p>}
      {step === 'team' && <TeamStep projectId={project_id} onSelectProject={id => void save({ project_id: id })} onEdit={setAgentDraft} />}
    </Dialog>
    {projectDraft && <ProjectForm draft={projectDraft} setDraft={setProjectDraft} onSave={() => void createProject()} />}
    {agentDraft && <AgentDialog draft={agentDraft} setDraft={setAgentDraft} />}
  </>;
}
