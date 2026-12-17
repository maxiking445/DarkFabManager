import type { AgentProfile, ModelChoice, Providers } from '../../services/types.ts';

export const modelLabel = (model: string | undefined) => model || 'Provider default';

const rolesOf = (agent: AgentProfile) => agent.roles?.length ? agent.roles : agent.role ? [agent.role] : [];

/** Problems of a profile. They are shown as warnings and never block the setup guide. */
export function agentWarnings(agent: AgentProfile, providers: Providers): string[] {
  const installed = providers.ollama?.available ? providers.ollama.models : undefined;
  return [
    !agent.name?.trim() && 'No name.',
    !rolesOf(agent).length && 'No role.',
    !agent.provider && 'No provider.',
    !agent.model && 'No model selected, so DarkFab does not pick this agent automatically.',
    agent.provider === 'ollama' && agent.model && installed && !installed.includes(agent.model) && 'This model is not installed in Ollama.'
  ].filter((warning): warning is string => !!warning);
}

export type Override = {
  role: string;
  provider: string;
  model: string;
  /** False while an agent can be picked for the role, because the agent's own model then wins. */
  inEffect: boolean;
};

/** Project role models that differ from what the agents of that role are set to. */
export function projectOverrides(roleModels: Record<string, ModelChoice> | undefined, agents: AgentProfile[]): Override[] {
  return Object.entries(roleModels ?? {}).flatMap(([role, choice]) => {
    if (!choice?.provider) return [];
    const holders = agents.filter(agent => rolesOf(agent).includes(role));
    const model = choice.model || '';
    if (holders.length && holders.every(agent => agent.provider === choice.provider && (agent.model || '') === model)) return [];
    // Same rule as the backend's automatic assignment (engine/context.ts).
    const inEffect = !holders.some(agent => agent.enabled !== false && agent.provider && agent.model);
    return [{ role, provider: choice.provider, model, inEffect }];
  });
}

/** An AI provider is usable: a signed-in CLI or a reachable Ollama. */
export const hasAiProvider = (providers: Providers) =>
  ['codex', 'claude'].some(name => providers[name]?.available && providers[name]?.authenticated) || !!providers.ollama?.available;
