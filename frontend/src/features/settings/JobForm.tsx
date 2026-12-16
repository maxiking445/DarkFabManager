import { useState, type Dispatch, type SetStateAction } from 'react';
import { dailyCron, previewSchedule } from '../../lib/schedule.ts';
import { api } from '../../services/client.ts';
import type { JobDraft } from '../../services/types.ts';
import { Button, CheckboxOption, Dialog, FormGrid, SelectField, TextField } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';

type Props = {
  draft: JobDraft;
  setDraft: Dispatch<SetStateAction<JobDraft | null>>;
};

export function JobForm({ draft, setDraft }: Props) {
  const { state, setState, projectId, act } = useWorkspace();
  const update = (patch: Partial<JobDraft>) => setDraft({ ...draft, ...patch });

  const [mode, setMode] = useState<'daily' | 'cron'>(draft.cron ? 'cron' : 'daily');
  const preview = previewSchedule(draft, mode);

  const save = () => act(async () => {
    if (preview.error) throw Error(preview.error);
    const body = {
      ...draft,
      project_id: draft.scope === 'global' ? null : Number(draft.project_id) || null,
      agent_id: Number(draft.agent_id) || null
    };
    if (draft.id) await api.updateJob(draft.id, body); else await api.createJob(body);
    setDraft(null);
    setState(await api.state());
  }, 'Schedule saved');

  return <Dialog title={draft.id ? 'Edit job' : 'New scheduled job'} onDismiss={() => setDraft(null)} bodyClassName="form"
    actions={<Button variant="primary" onClick={save}>Save job</Button>}>
    <TextField label="Title" value={draft.title} onChange={title => update({ title })} />
    <TextField multiline label="Instructions" value={draft.instructions} onChange={instructions => update({ instructions })} />
    <FormGrid>
      <SelectField label="Scope" value={draft.scope}
        onChange={e => update({ scope: e.target.value as 'global' | 'project', project_id: e.target.value === 'global' ? null : draft.project_id || projectId })}>
        <option value="global">All projects / container</option>
        <option value="project">Project</option>
      </SelectField>
      <SelectField label="Project" disabled={draft.scope === 'global'} value={draft.project_id || ''} onChange={e => update({ project_id: Number(e.target.value) })}>
        <option value="">Choose project</option>
        {state.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
      </SelectField>
      <SelectField label="Agent" value={draft.agent_id || ''} onChange={e => update({ agent_id: e.target.value ? Number(e.target.value) : null })}>
        <option value="">Default worker</option>
        {state.agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
      </SelectField>
      <SelectField label="Schedule" value={mode}
        onChange={e => {
          const next = e.target.value as 'daily' | 'cron';
          setMode(next);
          update({ cron: next === 'cron' ? dailyCron(draft.utc_time) : '' });
        }}>
        <option value="daily">Daily at a fixed time</option>
        <option value="cron">Cron expression</option>
      </SelectField>
      {mode === 'daily'
        ? <label className="field"><span>Time</span>
          <input type="time" value={draft.utc_time} onChange={e => update({ utc_time: e.target.value })} />
        </label>
        : <TextField label="Cron expression" placeholder="*/3 * * * *" value={draft.cron} onChange={cron => update({ cron })} />}
      <TextField label="Timezone" value={draft.timezone} onChange={timezone => update({ timezone })} />
    </FormGrid>
    {preview.error
      ? <p className="schedule-preview error" role="alert">{preview.error}</p>
      : <p className="schedule-preview" role="status">{preview.description}. Next run: {preview.next} ({draft.timezone || 'UTC'}, {preview.offset})</p>}
    <CheckboxOption checked={!!draft.enabled} onChange={enabled => update({ enabled: enabled ? 1 : 0 })}>Enabled</CheckboxOption>
  </Dialog>;
}
