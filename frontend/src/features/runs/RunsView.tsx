import { api } from '../../services/client.ts';
import type { RunEvent } from '../../services/types.ts';
import { Button, Page, PageTitle } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { RunList, type RunListItem } from './RunList.tsx';

type Props = {
  expandedRun: RunListItem | null;
  events: RunEvent[];
  placeholder: string;
};

/** Live agent activity and saved results, with the console of the selected run inline. */
export function RunsView({ expandedRun, events, placeholder }: Props) {
  const { state, projectId, act } = useWorkspace();
  const paused = !!state.settings.paused;
  return <Page>
    <PageTitle eyebrow="AUTOMATION" title="Runs" description="Live agent activity and saved results."
      actions={<Button onClick={() => act(() => api.saveSettings({ paused: !paused }), paused ? 'Scheduler resumed' : 'Scheduler paused')}>
        {paused ? 'Resume scheduler' : 'Pause scheduler'}
      </Button>} />
    <RunList projectId={projectId} runs={state.runs} selected={expandedRun} events={events} placeholder={placeholder}
      cancel={id => act(() => api.cancelRun(id), 'Cancellation requested')} />
  </Page>;
}
