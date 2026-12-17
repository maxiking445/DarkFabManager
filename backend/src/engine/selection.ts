import { row, rows, run, parse, setting } from '../db.ts';
import type { Role } from '../agents.ts';
import { pauseReason } from './cooldown.ts';
import { providerProblem } from './health.ts';

type Ticket = Record<string, any>;
type Agent = Record<string, any>;

export type Selection = {
  /** The agent that takes the next run. With a reason set, it is only the one that would. */
  agent?: Agent;
  /** Why no run can start now. */
  reason?: string;
  /** Required capabilities that nobody who could be chosen offers. */
  missing: string[];
  /** No enabled, configured profile has the role at all. */
  noProfile?: boolean;
};

const words = (value: unknown) => new Set(String(value || '').split(/[,\n]/).map(entry => entry.trim().toLowerCase()).filter(Boolean));

function hasRole(agent: Agent, role: Role) {
  return agent.role === role || parse<string[]>(agent.roles || '[]', []).includes(role);
}

function lacking(agent: Agent, required: string[]) {
  const offered = words(agent.capabilities);
  return required.filter(value => !offered.has(value.trim().toLowerCase()));
}

/** The agent a human picked for this run: next-run assignment, ticket assignment or reviewer chain. */
function explicitAgentId(ticket: Ticket, role: Role): number | undefined {
  const next = row('SELECT agent_id FROM ticket_next_agents WHERE ticket_id=? AND role=?', ticket.id, role);
  if (next) return next.agent_id;
  const assigned = parse<Record<string, number>>(ticket.agent_assignments || '{}', {})[role];
  if (assigned) return assigned;
  if (role !== 'review') return;
  const reviewers = parse<number[]>(ticket.review_agents || '[]', []);
  const passed = Number(row("SELECT COUNT(*) AS n FROM checks WHERE ticket_id=? AND kind='review' AND status='pass'", ticket.id)?.n || 0);
  return reviewers[passed];
}

/** Why a provider/model cannot start another run now: health, quota cooldown or provider limit. */
export function unavailableReason(provider: string, model: string): string | undefined {
  const problem = providerProblem(provider, model);
  if (problem) return problem;
  const pause = pauseReason(provider, model);
  if (pause) return `paused: ${pause.reason}`;
  const limit = Number(parse<any>(setting('providerLimits'), {})[provider] || 0);
  if (limit && Number(row("SELECT COUNT(*) AS n FROM runs WHERE status='running' AND provider=?", provider)?.n || 0) >= limit) {
    return `provider limit reached for ${provider}`;
  }
}

/** Running runs of an agent. Global runner jobs keep the agent in `agent_id`. */
function load(agentId: number) {
  return Number(row(`SELECT COUNT(*) AS n FROM runs WHERE status='running'
    AND COALESCE(json_extract(snapshot,'$.agent.id'),json_extract(snapshot,'$.agent_id'))=?`, agentId)?.n || 0);
}

const lastTurn = (agentId: number) => Number(row('SELECT turn FROM agent_turns WHERE agent_id=?', agentId)?.turn || 0);

/** Why this agent cannot take a run now. An agent works on one run at a time. */
function agentBlocked(agent: Agent, claimed: ReadonlySet<number>) {
  return unavailableReason(agent.provider, agent.model)
    ?? (claimed.has(agent.id) || load(agent.id) ? 'busy with another run' : undefined);
}

/** Moves the agent to the back of the line. */
export function recordTurn(agentId: number) {
  run(`INSERT INTO agent_turns(agent_id,turn) VALUES (?,(SELECT COALESCE(MAX(turn),0)+1 FROM agent_turns))
    ON CONFLICT(agent_id) DO UPDATE SET turn=excluded.turn`, agentId);
}

/** Lowest load first, then whoever waited longest, then the profile ID. */
function fairest(agents: Agent[]) {
  return agents.map(agent => ({ agent, load: load(agent.id), turn: lastTurn(agent.id) }))
    .sort((a, b) => a.load - b.load || a.turn - b.turn || a.agent.id - b.agent.id)[0]?.agent;
}

/** `claimed` holds agents that are already spoken for, although their run has not started. */
export function selectAgent(ticket: Ticket, role: Role, claimed: ReadonlySet<number> = new Set()): Selection {
  const required = parse<Record<string, string[]>>(ticket.required_capabilities || '{}', {})[role] || [];
  const chosen = explicitAgentId(ticket, role);
  if (chosen) {
    const agent = row('SELECT * FROM agent_profiles WHERE id=?', chosen);
    const unusable = !agent ? `Assigned agent ${chosen} no longer exists`
      : !agent.enabled ? `Assigned agent ${agent.name} is disabled`
      : !agent.provider || !agent.model ? `Assigned agent ${agent.name} has no provider and model`
      : !hasRole(agent, role) ? `Assigned agent ${agent.name} does not have the ${role} role`
      : undefined;
    if (unusable) return { reason: unusable, missing: [] };
    const missing = lacking(agent!, required);
    if (missing.length) return { agent, missing, reason: `Assigned agent ${agent!.name} lacks: ${missing.join(', ')}` };
    const blocked = agentBlocked(agent!, claimed);
    return { agent, missing: [], reason: blocked && `Assigned agent ${agent!.name}: ${blocked}` };
  }

  const withRole = rows("SELECT * FROM agent_profiles WHERE enabled=1 AND provider!='' AND model!='' ORDER BY id")
    .filter(agent => hasRole(agent, role));
  if (!withRole.length) return { noProfile: true, missing: required, reason: `No enabled ${role} agent with a provider and model` };
  const eligible = withRole.filter(agent => !lacking(agent, required).length);
  if (!eligible.length) {
    const missing = lacking(withRole[0], required);
    return { missing, reason: `Assign an agent with: ${missing.join(', ')}` };
  }
  const free = eligible.filter(agent => !agentBlocked(agent, claimed));
  if (free.length) return { agent: fairest(free), missing: [] };
  const why = eligible.map(agent => `${agent.name}: ${agentBlocked(agent, claimed)}`).join('; ');
  return { agent: fairest(eligible), missing: [], reason: `No eligible ${role} agent is available (${why})` };
}
