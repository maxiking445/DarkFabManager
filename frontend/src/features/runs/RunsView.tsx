import { api } from '../../services/client.ts';
import type { RunEvent } from '../../services/types.ts';
import { Button, Page, PageTitle, SelectField, Tabs } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { routeHash } from '../../lib/navigation.ts';
import { QueueTab } from './QueueTab.tsx';
import { RunList, RUN_SOURCES, runSource, type RunListItem, type RunSource } from './RunList.tsx';
import { useRunHistory } from './useRunHistory.ts';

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
  const history = useRunHistory();
  const { source, role } = history;
  const filtered = !!(source || role);
  const matches = !!expandedRun && (!source || runSource(expandedRun) === source) && (!role || expandedRun.role === role);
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
    {queue ? <QueueTab /> : <>
      <div className="run-filters" role="group" aria-label="Filter runs">
        <SelectField label="Source" value={source} onChange={event => history.setSource(event.target.value as RunSource | '')}>
          <option value="">All sources</option>
          {Object.entries(RUN_SOURCES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </SelectField>
        <SelectField label="Role" value={role} onChange={event => history.setRole(event.target.value)}>
          <option value="">All roles</option>
          {history.roles.map(key => <option key={key} value={key}>{state.roleCatalog.find(entry => entry.key === key)?.name ?? key}</option>)}
        </SelectField>
        <Button disabled={!filtered} onClick={history.clear}>Clear filters</Button>
      </div>
      {!history.runs ? <p className="muted">Loading…</p> : <>
        {!history.runs.length && <p className="muted">{filtered ? 'No runs match these filters.' : 'No runs yet.'}</p>}
        <RunList projectId={projectId} runs={history.runs} selected={expandedRun} pinSelected={matches || !filtered}
          events={events} placeholder={placeholder} cancel={id => act(() => api.cancelRun(id), 'Cancellation requested')} />
        {history.hasMore && <Button onClick={history.loadMore}>Load older runs</Button>}
      </>}
    </>}
  </Page>;
}
