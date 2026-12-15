import { useState } from 'react';
import { RoleIcon } from '../settings/RoleIcon.tsx';
import { Avatar } from '../../components/ui/Avatar.tsx';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { ROLE_LABELS } from '../../lib/labels.ts';
import type { Assignee, AssigneeInput, TicketDetail } from '../../services/types.ts';

const EMPTY: Assignee = { kind: 'unassigned', agent_id: null, role: null };

export function AssigneeIdentity({ assignee = EMPTY, compact = false }: { assignee?: Assignee; compact?: boolean }) {
  const { state } = useWorkspace();
  const agent = state.agents.find(agent => agent.id === assignee.agent_id);
  const role = assignee.role && (state.roleCatalog?.find(item => item.key === assignee.role)?.name ?? ROLE_LABELS[assignee.role] ?? assignee.role);
  const roleIcon = assignee.role ? state.roleCatalog?.find(item => item.key === assignee.role)?.icon : undefined;
  const human = assignee.kind === 'human';
  const name = human ? state.profile?.name ?? 'You' : agent?.name ?? 'Unassigned';
  const fallback = !human && !agent && role ? `${role} agent` : undefined;
  const title = human ? name : fallback ? `${name} · ${fallback}` : [name, role].filter(Boolean).join(' · ');
  return <span className="assignee-identity">
    <Avatar name={human || agent ? name : ''} title={compact ? title : undefined}
      image={human ? state.profile?.avatar : undefined} animal={agent?.avatar ?? (fallback ? 'robot' : undefined)} />
    {!compact && <span><strong>{name}</strong>{!human && (fallback || role) && <small>{assignee.role && <RoleIcon icon={roleIcon} />}{fallback || role}</small>}</span>}
  </span>;
}

export function TicketAssignee({ ticket, onChange }: { ticket: TicketDetail; onChange: (input: AssigneeInput) => Promise<void> }) {
  const { state } = useWorkspace();
  const [saving, setSaving] = useState(false);
  const options = state.agents.filter(agent => agent.enabled !== false && agent.provider && agent.model).flatMap(agent =>
    (agent.roles || [agent.role]).filter(Boolean).map(role => ({
      value: `${agent.id}:${role}`,
      input: { kind: 'agent', agent_id: agent.id, role } as const,
      label: `${agent.name} (${state.roleCatalog?.find(item => item.key === role)?.name ?? ROLE_LABELS[role] ?? role})`
    }))
  );
  return <div className="ticket-assignee">
    <div><small className="muted">Assignee</small><AssigneeIdentity assignee={ticket.assignee} /></div>
    <label className="field">
      <span>{ticket.needs_attention ? 'Agent for next run' : 'Reassign ticket'}</span>
      <select value="" disabled={ticket.assignment_locked || saving} onChange={async event => {
        const value = event.target.value;
        const agent = options.find(option => option.value === value);
        setSaving(true);
        try {
          if (agent) await onChange(agent.input);
          else if (value === 'human' || value === 'unassigned') await onChange({ kind: value });
        } finally {
          setSaving(false);
        }
      }}>
        <option value="" disabled>{ticket.assignment_locked ? 'Run in progress' : 'Choose assignee'}</option>
        {!ticket.needs_attention && <option value="human">{state.profile?.name || 'Assigned to me'}</option>}
        <option value="unassigned">{ticket.needs_attention ? 'Use workflow agent' : 'Unassigned'}</option>
        {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </label>
  </div>;
}
