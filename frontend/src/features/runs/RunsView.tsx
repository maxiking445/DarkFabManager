import { api } from '../../services/client.ts';
import type { RunEvent } from '../../services/types.ts';
import { Button, Page, PageTitle, Tabs } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { routeHash } from '../../lib/navigation.ts';
import { QueueTab } from './QueueTab.tsx';
import { RunList, type RunFilter, type RunListItem } from './RunList.tsx';
import { useState } from 'react';
import { RUN_STATUSES, RUN_STATUS_LABELS, RUN_VERDICTS, RUN_VERDICT_LABELS } from '@darkfab/contract/run-state';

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
  const [filter, setFilter] = useState<RunFilter>({ status: '', verdict: '' });
  return <Page>
    <PageTitle eyebrow="AUTOMATION" title="Runs" description="Live agent activity and saved results."
      actions={<Button onClick={() => act(() => api.saveSettings({ paused: !paused }), paused ? 'Scheduler resumed' : 'Scheduler paused')}>
        {paused ? 'Resume scheduler' : 'Pause scheduler'}
      </Button>} />
    <Tabs active={queue ? 'queue' : 'runs'} tabs={[
      { id: 'runs', label: 'Runs', href: routeHash('runs', projectId) },
      { id: 'queue', label: 'Waiting for a worker', href: routeHash('runs', projectId, 'queue') }
    ]} />
    {queue ? <QueueTab /> : <>
      <div className="run-filters">
        <label>Execution state<select value={filter.status} onChange={e => setFilter({ ...filter, status: e.target.value as RunFilter['status'] })}>
          <option value="">All states</option>
          {RUN_STATUSES.map(status => <option key={status} value={status}>{RUN_STATUS_LABELS[status]}</option>)}
        </select></label>
        <label>Verdict<select value={filter.verdict} onChange={e => setFilter({ ...filter, verdict: e.target.value as RunFilter['verdict'] })}>
          <option value="">All verdicts</option>
          {RUN_VERDICTS.map(verdict => <option key={verdict} value={verdict}>{RUN_VERDICT_LABELS[verdict]}</option>)}
        </select></label>
      </div>
      <RunList projectId={projectId} runs={state.runs} selected={expandedRun} events={events} placeholder={placeholder} filter={filter}
        cancel={id => act(() => api.cancelRun(id), 'Cancellation requested')} />
    </>}
  </Page>;
}
