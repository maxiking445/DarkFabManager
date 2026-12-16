import type { components } from '@darkfab/contract/schema';
import type { Role } from '../agents.ts';
import { row, rows, run, parse, setting, transaction } from '../db.ts';
import { userProfile } from '../user-profile.ts';
import { assignedAgent } from './context.ts';

type Assignee = components['schemas']['Assignee'];
type AssigneeInput = components['schemas']['AssigneeInput'];

const unassigned: Assignee = { kind: 'unassigned', agent_id: null, role: null };
const humanFlags = new Set([
  'question', 'conflict', 'needs_human', 'approval_needed', 'blocked', 'capability',
  'auth', 'model', 'failure', 'checks_failed', 'merge_wait', 'pr_closed', 'stale', 'paused', 'cancelled', 'prerequisite'
]);

export function needsAttention(ticket: Record<string, any>) {
  // A scheduled retry means the manager still handles the problem itself.
  return ticket.status !== 'done' && !ticket.retry_at &&
    (humanFlags.has(ticket.flag) || (ticket.flag === 'quota' && setting('autoRetryQuota') !== 'true'));
}

export function activeTicketRun(ticketId: number) {
  return row("SELECT role,snapshot FROM runs WHERE ticket_id=? AND status='running' ORDER BY id DESC LIMIT 1", ticketId);
}

function stored(ticketId: number) {
  return row('SELECT kind,agent_id,role,manual FROM ticket_assignees WHERE ticket_id=?', ticketId) as
    (Assignee & { manual: number }) | undefined;
}

function lastStartedRun(ticketId: number) {
  return row('SELECT role,snapshot FROM runs WHERE ticket_id=? AND started_at IS NOT NULL ORDER BY id DESC LIMIT 1', ticketId) as
    { role: Role; snapshot: string } | undefined;
}

function workflowRole(ticket: Record<string, any>, previousRole?: string | null): Role | null {
  switch (ticket.status) {
    case 'ready_check': return 'clarify';
    case 'todo':
    case 'progress': return 'implement';
    case 'test': {
      if (ticket.flag === 'review_pending') return 'review';
      if (!ticket.flag) return 'test';
      return (previousRole ?? lastStartedRun(ticket.id)?.role) === 'review' ? 'review' : 'test';
    }
    default: return null;
  }
}

function agentAssignee(role: Role, agentId?: number): Assignee {
  return { kind: agentId ? 'agent' : 'unassigned', agent_id: agentId ?? null, role };
}

function assigneeFromRun(last: { role: Role; snapshot: string }): Assignee {
  const { agent } = parse<{ agent?: { id?: number; name?: string } }>(last.snapshot, {});
  if (agent?.id || !agent?.name) return agentAssignee(last.role, agent?.id);
  // Snapshots written before assignee tracking held the name but no profile ID.
  const matches = rows('SELECT id FROM agent_profiles WHERE name=? ORDER BY id LIMIT 2', agent.name);
  return agentAssignee(last.role, matches.length === 1 ? matches[0].id : undefined);
}

function automatedAssignee(ticket: Record<string, any>, previous?: Assignee, previousRole?: Role | null): Assignee {
  const role = workflowRole(ticket, previousRole);
  if (needsAttention(ticket)) return { kind: 'human', agent_id: null, role };
  if (ticket.status === 'done' || ticket.flag === 'checks_pending') {
    if (previous) return previous;
    const last = lastStartedRun(ticket.id);
    if (last) return assigneeFromRun(last);
  }
  return role ? agentAssignee(role, assignedAgent(ticket, role)?.id) : unassigned;
}

export function assigneeView(ticket: Record<string, any>) {
  const { kind, agent_id, role } = stored(ticket.id) ?? automatedAssignee(ticket);
  return { assignee: { kind, agent_id, role }, needs_attention: needsAttention(ticket), assignment_locked: !!activeTicketRun(ticket.id) };
}

function nameOf(assignee: Assignee) {
  if (assignee.kind === 'human') return userProfile()?.name ?? 'You';
  const name = assignee.agent_id && row('SELECT name FROM agent_profiles WHERE id=?', assignee.agent_id)?.name;
  if (name) return assignee.role ? `${name} (${assignee.role})` : name;
  return assignee.role ? `Unassigned (${assignee.role} agent)` : 'Unassigned';
}

function record(ticketId: number, description: string) {
  run('INSERT INTO assignment_activity(ticket_id,description) VALUES (?,?)', ticketId, description);
}

function save(ticketId: number, previous: Assignee, next: Assignee, manual = false) {
  run(`INSERT INTO ticket_assignees(ticket_id,kind,agent_id,role,manual) VALUES (?,?,?,?,?)
    ON CONFLICT(ticket_id) DO UPDATE SET kind=excluded.kind,agent_id=excluded.agent_id,role=excluded.role,manual=excluded.manual`,
  ticketId, next.kind, next.agent_id, next.role, manual ? 1 : 0);
  if (previous.kind !== next.kind || previous.agent_id !== next.agent_id ||
      (next.kind !== 'human' && previous.role !== next.role)) {
    record(ticketId, `Assignee changed from ${nameOf(previous)} to ${nameOf(next)}`);
  }
}

/** Call on a workflow transition. The previous assignment survives completion. */
export function syncAssignee(ticketId: number, reserved?: { role: Role; agentId?: number }, before?: Record<string, any>) {
  const ticket = row('SELECT * FROM tickets WHERE id=?', ticketId);
  if (!ticket) return;
  const previous = stored(ticket.id);
  const previousRole = previous?.manual ? undefined : previous?.role;
  const next = reserved
    ? agentAssignee(reserved.role, reserved.agentId)
    : automatedAssignee(ticket, previous, workflowRole(before ?? ticket, previousRole));
  save(ticketId, previous ?? unassigned, next);
}

export function refreshQueuedAssignees() {
  for (const ticket of rows("SELECT * FROM tickets WHERE (status IN ('ready_check','todo','test') AND flag IN ('','dependency','repair','review_pending')) OR flag='quota'")) {
    if (!activeTicketRun(ticket.id) && (!stored(ticket.id)?.manual || needsAttention(ticket))) syncAssignee(ticket.id);
  }
}

export function initializeAssignees() {
  transaction(() => {
    for (const ticket of rows("SELECT id FROM tickets WHERE NOT EXISTS (SELECT 1 FROM ticket_assignees WHERE ticket_id=tickets.id)")) {
      syncAssignee(ticket.id);
    }
    refreshQueuedAssignees();
  });
}

/** When retrying a blocked review, resume the review slot that was interrupted. */
export function resumeFlag(ticket: Record<string, any>) {
  if (ticket.status !== 'test' || ['checks_failed', 'merge_wait', 'stale'].includes(ticket.flag)) return '';
  const previous = stored(ticket.id);
  if (workflowRole(ticket, previous?.manual ? undefined : previous?.role) === 'review') return 'review_pending';
  return '';
}

export function assignManually(ticket: Record<string, any>, input: AssigneeInput): string | undefined {
  const current = stored(ticket.id);
  const previous = current ?? automatedAssignee(ticket);
  const role = workflowRole(ticket, current?.manual ? undefined : current?.role);
  let next: Assignee = { kind: input.kind, agent_id: null, role: input.kind === 'human' ? role : null };
  if (input.kind === 'agent') {
    const agent = row("SELECT * FROM agent_profiles WHERE enabled=1 AND provider!='' AND model!='' AND id=?", input.agent_id ?? 0);
    const roles = parse<string[]>(agent?.roles ?? '[]', []);
    if (agent?.role && !roles.includes(agent.role)) roles.push(agent.role);
    const chosenRole = input.role ?? (role && roles.includes(role) ? role : roles[0]);
    if (!agent || !chosenRole || !roles.includes(chosenRole)) return 'Choose an enabled agent with the selected role, provider and model';
    next = { kind: 'agent', agent_id: agent.id, role: chosenRole };
  }
  transaction(() => {
    if (next.agent_id && next.role) {
      const result = run(`INSERT INTO ticket_next_agents(ticket_id,role,agent_id) VALUES (?,?,?)
        ON CONFLICT(ticket_id,role) DO UPDATE SET agent_id=excluded.agent_id WHERE agent_id<>excluded.agent_id`,
      ticket.id, next.role, next.agent_id);
      if (result.changes && (needsAttention(ticket) || (previous.agent_id === next.agent_id && previous.role === next.role))) {
        record(ticket.id, `Next ${next.role} run assigned to ${nameOf(next)}`);
      }
    } else {
      const result = run('DELETE FROM ticket_next_agents WHERE ticket_id=?', ticket.id);
      if (result.changes && needsAttention(ticket)) record(ticket.id, 'Cleared manual assignments for upcoming runs');
    }
    // The intervention owns the ticket until the existing workflow action clears it.
    if (needsAttention(ticket)) {
      save(ticket.id, previous, automatedAssignee(ticket, previous, role));
    } else {
      save(ticket.id, previous, next, true);
    }
  });
}

export function finishAgentAssignment(ticketId: number, role: Role) {
  run('DELETE FROM ticket_next_agents WHERE ticket_id=? AND role=?', ticketId, role);
}
