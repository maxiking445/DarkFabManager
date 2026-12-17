import { Button, Panel } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { useSaveOnboarding } from './useOnboarding.ts';

const STEP_NAMES = { provider: 'provider setup', project: 'project creation' };

/** Settings entry to reopen the setup guide. Neither action changes any configuration. */
export function SetupGuidePanel() {
  const { state } = useWorkspace();
  const save = useSaveOnboarding();
  const onboarding = state.onboarding;
  if (!onboarding) return null;
  const { status, skipped, step } = onboarding;
  const completed = status === 'completed';

  return <Panel>
    <h2>Setup guide</h2>
    <p className="muted">{completed ? 'Completed.' : 'Not completed.'}{skipped.length > 0 && ` Skipped: ${skipped.map(s => STEP_NAMES[s]).join(', ')}.`}</p>
    {(!completed || skipped.length > 0) && <Button variant="primary"
      onClick={() => void save({ status: 'pending', step: completed ? skipped[0] : step })}>Resume setup</Button>}
    <Button onClick={() => void save({ status: 'pending', step: 'provider', skipped: [], project_id: 0 })}>Restart setup</Button>
  </Panel>;
}
