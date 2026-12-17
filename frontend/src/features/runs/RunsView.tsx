import { api } from '../../services/client.ts';
import type { RunEvent } from '../../services/types.ts';
import { Button, Page, PageTitle, Tabs } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { routeHash } from '../../lib/navigation.ts';
import { QueueTab } from './QueueTab.tsx';
import { RunList, type RunListItem } from './RunList.tsx';

type Props = {
  /** True while the "Waiting" tab is selected. */
  queue: boolean;
  expandedRun: RunListItem | null;
  events: RunEvent[];
  placeholder: string;
};

/** Live agent activity and saved results, with the console of the selected run inline. */
export function RunsView({ queue, expandedRun, events, placeholder }: Props) {
  const { state, projectId, act } = useWorkspace();
  const paused = !!state.settings.paused;
  return <Page>
    <PageTitle eyebrow="AUTOMATION" title="Runs" description="Live agent activity and saved results."
      actions={<>
        <Button onClick={() => act(() => api.resumeAllWorkers(), paused
          ? 'Retry requested. The scheduler is paused, so nothing starts until you resume it.'
          : 'Paused providers are being retried and eligible tickets dispatched')}>Resume all workers</Button>
        <Button onClick={() => act(() => api.saveSettings({ paused: !paused }), paused ? 'Scheduler resumed' : 'Scheduler paused')}>
          {paused ? 'Resume scheduler' : 'Pause scheduler'}
        </Button>
      </>} />
    <Tabs active={queue ? 'queue' : 'runs'} tabs={[
      { id: 'runs', label: 'Runs', href: routeHash('runs', projectId) },
      { id: 'queue', label: 'Waiting for a worker', href: routeHash('runs', projectId, 'queue') }
    ]} />
    {queue ? <QueueTab /> : <RunList projectId={projectId} runs={state.runs} selected={expandedRun} events={events} placeholder={placeholder}
      cancel={id => act(() => api.cancelRun(id), 'Cancellation requested')} />}
  </Page>;
}
