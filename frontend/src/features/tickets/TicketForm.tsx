import type { Dispatch, SetStateAction } from 'react';
import type { AgentProfile, CheckConfig, TicketDraft, TicketType } from '../../services/types.ts';
import { Button, FormActions, FormGrid, PanelHead, SelectField, TextField } from '../../components/ui/index.ts';
import { assignableAgents } from '../../lib/agents.ts';
import { MODEL_ROLES, ROLES } from '../../lib/labels.ts';
import { ProviderOptions } from '../shared/ProviderOptions.tsx';

type Props = {
  draft: TicketDraft;
  setDraft: Dispatch<SetStateAction<TicketDraft | null>>;
  agents: AgentProfile[];
  saving: boolean;
  /** True when an existing ticket was changed. */
  dirty: boolean;
  onSave: () => void;
};

const splitList = (value: string) => value.split(',').map(x => x.trim()).filter(Boolean);

/** Full ticket editor shown inside the ticket dialog. */
export function TicketForm({ draft, setDraft, agents, saving, dirty, onSave }: Props) {
  const update = (patch: Partial<TicketDraft>) => setDraft({ ...draft, ...patch });
  const http = draft.check_config?.http?.[0];
  const updateHttp = (patch: Partial<NonNullable<CheckConfig['http']>[number]>) =>
    update({ check_config: { ...draft.check_config, http: [{ ...http, ...patch }] } });
  const updateModel = (role: string, patch: { provider?: string; model?: string }) =>
    update({ role_models: { ...draft.role_models, [role]: { provider: draft.role_models?.[role]?.provider || 'codex', ...patch, model: patch.model ?? (draft.role_models?.[role]?.model || '') } } });

  return <fieldset disabled={saving} className="panel form">
    <PanelHead heading="h1" title={draft.id ? `Edit DF-${draft.id}` : 'New ticket'} />
    <TextField label="Title" value={draft.title} onChange={title => update({ title })} />
    <SelectField label="Type" value={draft.ticket_type} onChange={e => update({ ticket_type: e.target.value as TicketType })}>
      <option value="feature">Feature</option>
      <option value="bugfix">Bug</option>
    </SelectField>
    <TextField multiline label="Description" value={draft.description} onChange={description => update({ description })} />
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
      <SelectField label="Priority" value={draft.priority} onChange={e => update({ priority: Number(e.target.value) })}>
        {[1, 2, 3, 4].map(n => <option value={n} key={n}>P{n}</option>)}
      </SelectField>
      {['implement', 'test'].map(role => <TextField key={role} label={`Required ${role} capabilities (comma separated)`}
        value={(draft.required_capabilities?.[role] || []).join(', ')}
        onChange={value => update({ required_capabilities: { ...draft.required_capabilities, [role]: splitList(value) } })} />)}
      {ROLES.map(role => <SelectField key={'assignment-' + role} label={`${role} profile`} value={draft.agent_assignments?.[role] || ''}
        onChange={e => update({ agent_assignments: { ...draft.agent_assignments, [role]: Number(e.target.value) || 0 } })}>
        <option value="">Project default</option>
        {assignableAgents(agents, role).map(agent =>
          <option key={agent.id} value={agent.id}>{agent.name} ({(agent.roles || [agent.role]).join(', ')}) · {agent.provider} {agent.model}</option>)}
      </SelectField>)}
      {MODEL_ROLES.map(role => <div className="model-row" key={role}>
        <span>{role} agent</span>
        <select value={draft.role_models?.[role]?.provider || ''} onChange={e => updateModel(role, { provider: e.target.value })}>
          <option value="">Project default</option>
          <ProviderOptions />
        </select>
        <input placeholder="Model ID (optional)" value={draft.role_models?.[role]?.model || ''}
          onChange={e => updateModel(role, { model: e.target.value })} />
      </div>)}
    </FormGrid>
    <FormActions>
      <Button onClick={() => { if (!dirty || window.confirm('Discard unsaved edits?')) setDraft(null); }}>Cancel</Button>
      <Button variant="primary" onClick={onSave}>Save ticket</Button>
    </FormActions>
  </fieldset>;
}
