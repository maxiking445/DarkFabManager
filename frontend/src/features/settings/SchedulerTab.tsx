import { api } from '../../services/client.ts';
import type { JobDraft } from '../../services/types.ts';
import { Badge, Button, Panel, PanelHead } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { emptyJob } from '../../lib/drafts.ts';
import { RunJobButton } from './RunJobButton.tsx';

type Props = { onEdit: (job: JobDraft) => void };

export function SchedulerTab({ onEdit }: Props) {
  const { state, act } = useWorkspace();
  return <Panel>
    <PanelHead title="Scheduler" description="Run project or global agent jobs on a schedule."
      action={<Button variant="primary" onClick={() => onEdit(emptyJob())}>+ New job</Button>} />
    <div className="list">{state.jobs.map(job =>
      <div className="list-row" key={job.id}>
        <div><strong>{job.title}</strong><small>{job.utc_time} · {job.timezone} · {job.scope}</small></div>
        <div className="button-group">
          <span><Badge status={job.enabled ? 'enabled' : 'disabled'} /></span>
          <RunJobButton title={job.title} onRun={() => act(() => api.runJob(job.id), `Run requested for ${job.title}`)} />
          <Button onClick={() => onEdit({ ...job })}>Edit</Button>
        </div>
      </div>)}
    </div>
  </Panel>;
}
