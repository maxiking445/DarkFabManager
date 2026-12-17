import { api } from '../../services/client.ts';
import type { JobDraft } from '../../services/types.ts';
import { Badge, Button, Panel, PanelHead } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { emptyJob } from '../../lib/drafts.ts';
import { RunJobButton } from './RunJobButton.tsx';
import { formatStarted, nextOccurrence, runOutcome, describeSchedule, zoneOffset } from '../../lib/schedule.ts';

type Props = { highlighted: number; onEdit: (job: JobDraft) => void };

export function SchedulerTab({ highlighted, onEdit }: Props) {
  const { state, setState, act, setError } = useWorkspace();
  const setEnabled = async (id: number, enabled: boolean) => {
    const apply = (value: boolean) => setState(prev => ({ ...prev, jobs: prev.jobs.map(j => j.id === id ? { ...j, enabled: value ? 1 : 0 } : j) }));
    apply(enabled);
    try { await api.setJobEnabled(id, enabled); }
    catch (e) { apply(!enabled); setError(e instanceof Error ? e.message : String(e)); }
  };
  return <Panel>
    <PanelHead title="Scheduler" description="Run project or global agent jobs on a schedule."
      action={<Button variant="primary" onClick={() => onEdit(emptyJob())}>+ New job</Button>} />
    <div className="table-scroll" role="region" aria-label="Scheduled jobs" tabIndex={0}>
      <table className="job-table">
        <thead><tr>{['Title', 'Scope', 'Schedule', 'Next scheduled', 'Last run', 'Actions'].map(heading => <th key={heading} scope="col">{heading}</th>)}</tr></thead>
        <tbody>{state.jobs.map(job => {
          const last = job.last_run;
          const outcome = last && runOutcome(last);
          const marked = job.id === highlighted;
          return <tr key={job.id} aria-current={marked || undefined} className={marked ? 'is-linked' : undefined}
            ref={marked ? element => element?.scrollIntoView?.({ block: 'nearest' }) : undefined}>
            <th scope="row">{job.title}</th>
            <td>{job.scope === 'global' ? 'Global' : state.projects.find(project => project.id === job.project_id)?.name ?? 'Unknown project'}</td>
            <td>{describeSchedule(job)}{job.cron && <><br /><code>{job.cron}</code></>}</td>
            <td>{job.enabled
              ? <><span>{nextOccurrence(job)}</span><br /><small>{job.timezone || 'UTC'}, {zoneOffset(job)}</small></>
              : 'Disabled'}</td>
            <td>
              {last && outcome
                ? <><span title={job.timezone}>{formatStarted(last.started_at, job.timezone)}</span> <Badge status={outcome.key} label={outcome.label} /></>
                : 'Never run'}
              {job.queued && <> <Badge status="queued" label="Queued" /></>}
            </td>
            <td>
              <div className="button-group">
                <RunJobButton title={job.title} onRun={() => act(() => api.runJob(job.id), `Run requested for ${job.title}`)} />
                <label className="switch" title={job.enabled ? 'Enabled' : 'Disabled'}>
                  <input type="checkbox" role="switch" aria-label={`${job.enabled ? 'Disable' : 'Enable'} ${job.title}`} checked={!!job.enabled} onChange={e => void setEnabled(job.id, e.target.checked)} />
                  <span className="switch-track" />
                </label>
                <Button onClick={() => onEdit({ ...job })}>Edit</Button>
              </div>
            </td>
          </tr>;
        })}</tbody>
      </table>
    </div>
  </Panel>;
}
