import type { AgentProfile } from '../services/types.ts';

const rolesOf = (agent: AgentProfile) => agent.roles || [agent.role];

/** Enabled agents that can take a role. */
export function assignableAgents(agents: AgentProfile[], role: string) {
  return agents.filter(agent => agent.enabled !== false && rolesOf(agent).includes(role));
}

export const invalidAgent = (agent: AgentProfile) =>
  !agent.name?.trim() || !agent.roles.length || !agent.provider?.trim() || !agent.model?.trim();
