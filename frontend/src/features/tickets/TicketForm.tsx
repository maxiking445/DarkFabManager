import type { Dispatch, SetStateAction } from 'react';
import type { AgentProfile, CheckConfig, TicketDraft, TicketType } from '../../services/types.ts';
import { FormGrid, IconSelect, SelectField, TextField } from '../../components/ui/index.ts';
import { assignableAgents } from '../../lib/agents.ts';
import { MODEL_ROLES, ROLES } from '../../lib/labels.ts';
import { MarkdownEditor } from '../markdown/MarkdownEditor.tsx';
import { RoleMark } from '../shared/RoleMark.tsx';
import { ProviderOptions } from '../shared/ProviderOptions.tsx';

type Props = {
  draft: TicketDraft;
  setDraft: Dispatch<SetStateAction<TicketDraft | null>>;
  agents: AgentProfile[];
  saving: boolean;
  /** True while an image upload is pending; saving then would lose the image. */
  onBusyChange: (busy: boolean) => void;
};

const splitList = (value: string) => value.split(',').map(x => x.trim()).filter(Boolean);

/** Full ticket editor shown inside the ticket dialog. */
export function TicketForm({ draft, setDraft, agents, saving, onBusyChange }: Props) {
  const update = (patch: Partial<TicketDraft>) => setDraft({ ...draft, ...patch });
  const http = draft.check_config?.http?.[0];
  const updateHttp = (patch: Partial<NonNullable<CheckConfig['http']>[number]>) =>
    update({ check_config: { ...draft.check_config, http: [{ ...http, ...patch }] } });
  const updateModel = (role: string, patch: { provider?: string; model?: string }) =>
    update({ role_models: { ...draft.role_models, [role]: { provider: draft.role_models?.[role]?.provider || 'codex', ...patch, model: patch.model ?? (draft.role_models?.[role]?.model || '') } } });

  return <fieldset disabled={saving} className="form">
    <TextField label="Title" value={draft.title} onChange={title => update({ title })} />
    <SelectField label="Type" value={draft.ticket_type} onChange={e => update({ ticket_type: e.target.value as TicketType })}>
      <option value="feature">Feature</option>
      <option value="bugfix">Bug</option>
    </SelectField>
    <MarkdownEditor label="Description" value={draft.description} onBusyChange={onBusyChange}
      onChange={change => setDraft(current => current && { ...current, description: change(current.description || '') })} />
    <TextField multiline label="Desired behavior" value={draft.desired_behavior} onChange={desired_behavior => update({ desired_behavior })} />
    <TextField multiline label="Unacceptable behavior" value={draft.unacceptable_behavior} onChange={unacceptable_behavior => update({ unacceptable_behavior })} />
    <TextField multiline label="Acceptance criteria" value={draft.acceptance} onChange={acceptance => update({ acceptance })} />
    <TextField multiline label="Implementation instructions" value={draft.instructions} onChange={instructions => update({ instructions })} />
    <TextField multiline label="Additional test instructions" value={draft.test_instructions} onChange={test_instructions => update({ test_instructions })} />
    <TextField label="Test command override" value={draft.check_config?.testCommand || ''}
      onChange={testCommand => update({ check_config: { ...draft.check_config, testCommand } })} />
    <FormGrid>
      <TextField label="HTTP check URL" value={http?.url || ''} onChange={url => updateHttp({ url })} />
      <SelectField label="HTTP method" value={http?.method || 'GET'} onChange={e => updateHttp({ method: e.target.value })}>
        <option>GET</option><option>POST</option><option>PUT</option><option>DELETE</option>
      </SelectField>
      <TextField label="Expected HTTP status" value={String(http?.expectedStatus || '')}
        onChange={value => updateHttp({ expectedStatus: Number(value) || 200 })} />
      <TextField label="Credential environment variable" value={http?.credentialEnv || ''} onChange={credentialEnv => updateHttp({ credentialEnv })} />
    </FormGrid>
    <FormGrid>
      {['implement', 'test', 'review'].map(role => <TextField key={role} label={<span><RoleMark role={role} />Required {role} capabilities (comma separated)</span>}
        value={(draft.required_capabilities?.[role] || []).join(', ')}
        onChange={value => update({ required_capabilities: { ...draft.required_capabilities, [role]: splitList(value) } })} />)}
      {ROLES.map(role => <IconSelect key={'assignment-' + role} label={<span><RoleMark role={role} />{role} profile</span>}
        value={String(draft.agent_assignments?.[role] || '')} placeholder="Project default" disabled={saving}
        options={[{ value: '', content: 'Project default' }, ...assignableAgents(agents, role).map(agent => ({
          value: String(agent.id),
          content: <>{agent.name} ({(agent.roles || [agent.role]).map((key, index) =>
            <span key={key}>{index > 0 && ', '}<RoleMark role={key} />{key}</span>)}) · {agent.provider} {agent.model}</>
        }))]}
        onChange={value => update({ agent_assignments: { ...draft.agent_assignments, [role]: Number(value) || 0 } })} />)}
      {MODEL_ROLES.map(role => <div className="model-row" key={role}>
        <span><RoleMark role={role} />{role} agent</span>
        <select value={draft.role_models?.[role]?.provider || ''} onChange={e => updateModel(role, { provider: e.target.value })}>
          <option value="">Project default</option>
          <ProviderOptions />
        </select>
        <input placeholder="Model ID (optional)" value={draft.role_models?.[role]?.model || ''}
          onChange={e => updateModel(role, { model: e.target.value })} />
      </div>)}
    </FormGrid>
  </fieldset>;
}
