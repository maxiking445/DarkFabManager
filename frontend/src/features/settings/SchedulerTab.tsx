import { api } from '../../services/client.ts';
import type { JobDraft } from '../../services/types.ts';
import { Button, Panel, PanelHead } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { emptyJob } from '../../lib/drafts.ts';
import { RunJobButton } from './RunJobButton.tsx';

type Props = { onEdit: (job: JobDraft) => void };

export function SchedulerTab({ onEdit }: Props) {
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
    <div className="list">{state.jobs.map(job =>
      <div className="list-row" key={job.id}>
        <div><strong>{job.title}</strong><small>{job.utc_time} · {job.timezone} · {job.scope}</small></div>
        <div className="button-group">
          <RunJobButton title={job.title} onRun={() => act(() => api.runJob(job.id), `Run requested for ${job.title}`)} />
          <Button onClick={() => onEdit({ ...job })}>Edit</Button>
          <label className="switch" title={job.enabled ? 'Enabled' : 'Disabled'}>
            <input type="checkbox" role="switch" aria-label={`${job.enabled ? 'Disable' : 'Enable'} ${job.title}`} checked={!!job.enabled} onChange={e => void setEnabled(job.id, e.target.checked)} />
            <span className="switch-track" />
          </label>
        </div>
      </div>)}
    </div>
  </Panel>;
}
