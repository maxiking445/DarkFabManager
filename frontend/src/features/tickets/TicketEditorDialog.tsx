import { useState, type Dispatch, type SetStateAction } from 'react';
import type { AgentProfile, TicketDraft, TicketType } from '../../services/types.ts';
import { Button, Dialog, SelectField, TextField } from '../../components/ui/index.ts';
import { MarkdownEditor } from '../markdown/MarkdownEditor.tsx';
import { RoleMark } from '../shared/RoleMark.tsx';
import { assignableAgents } from '../../lib/agents.ts';

type Props = {
  draft: TicketDraft;
  setDraft: Dispatch<SetStateAction<TicketDraft | null>>;
  agents: AgentProfile[];
  saving: boolean;
  error: string;
  onSave: () => void;
};

const WORKER_ROLES = ['clarify', 'implement', 'test', 'review'];

/** Quick editor on the board: the ticket text on the left, the worker chain on the right. */
export function TicketEditorDialog({ draft, setDraft, agents, saving, error, onSave }: Props) {
  const update = (patch: Partial<TicketDraft>) => setDraft({ ...draft, ...patch });
  const reviewers = draft.review_agents || [];
  const [uploading, setUploading] = useState(false);
  return <Dialog title={draft.id ? 'Edit ticket' : 'New ticket'} description="Define the work in the main area and the worker chain on the right."
    onDismiss={() => { if (!saving) setDraft(null); }} error={error} wide bodyClassName="form ticket-editor"
    actions={<Button disabled={saving || uploading} variant="primary" onClick={onSave}>{draft.id ? 'Save ticket' : 'Create draft'}</Button>}>
    <div className="ticket-layout">
      <div>
        <TextField label="Title" value={draft.title} onChange={title => update({ title })} />
        <SelectField label="Type" value={draft.ticket_type || 'feature'} onChange={e => update({ ticket_type: e.target.value as TicketType })}>
          <option value="feature">Feature</option>
          <option value="bugfix">Bug</option>
        </SelectField>
        <MarkdownEditor label="Description" value={draft.description} onBusyChange={setUploading}
          onChange={change => setDraft(current => current && { ...current, description: change(current.description || '') })} />
        <TextField multiline label="Desired behavior" value={draft.desired_behavior} onChange={desired_behavior => update({ desired_behavior })} />
        <TextField multiline label="Unacceptable behavior" value={draft.unacceptable_behavior} onChange={unacceptable_behavior => update({ unacceptable_behavior })} />
        <TextField multiline label="Acceptance criteria" value={draft.acceptance} onChange={acceptance => update({ acceptance })} />
      </div>
      <aside className="ticket-sidebar">
        <h3>Workers</h3>
        <p className="muted">Empty means the default agent for that role.</p>
        {WORKER_ROLES.map(role => <SelectField key={role} label={<span><RoleMark role={role} />{role}</span>} value={draft.agent_assignments?.[role] || ''}
          onChange={e => update({ agent_assignments: { ...draft.agent_assignments, [role]: Number(e.target.value) || 0 } })}>
          <option value="">Default agent</option>
          {assignableAgents(agents, role).map(agent => <option value={agent.id} key={agent.id}>{agent.name}</option>)}
        </SelectField>)}
        <label className="field">
          <span><RoleMark role="review" />Reviewers, in order</span>
          <div className="checkbox-list">{assignableAgents(agents, 'review').map(agent => <label key={agent.id}>
            <input type="checkbox" checked={reviewers.includes(agent.id)}
              onChange={e => update({ review_agents: e.target.checked ? [...reviewers, agent.id] : reviewers.filter(id => id !== agent.id) })} /> {agent.name}
          </label>)}</div>
        </label>
      </aside>
    </div>
  </Dialog>;
}
