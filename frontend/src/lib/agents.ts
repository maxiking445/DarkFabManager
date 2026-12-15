import type { AgentProfile, Ticket, TicketDetail } from '../services/types.ts';

const rolesOf = (agent: AgentProfile) => agent.roles || [agent.role];

/** Enabled agents that can take a role. */
export function assignableAgents(agents: AgentProfile[], role: string) {
  return agents.filter(agent => agent.enabled !== false && rolesOf(agent).includes(role));
}

/** The agent working on a ticket right now (assigned one, else the first suitable), if any. */
export function currentAgent(ticket: Ticket | TicketDetail, agents: AgentProfile[]) {
  if (ticket.status === 'done' || ticket.status === 'draft') return undefined;
  const role = ticket.status === 'ready_check' ? 'clarify' : ticket.status === 'test' ? 'test' : 'implement';
  return agents.find(agent => agent.id === ticket.agent_assignments?.[role])
    || agents.find(agent => agent.enabled !== false && rolesOf(agent).includes(role));
}

export const invalidAgent = (agent: AgentProfile) =>
  !agent.name?.trim() || !agent.roles.length || !agent.provider?.trim() || !agent.model?.trim();
