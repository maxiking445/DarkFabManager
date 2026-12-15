// Maps database rows to the JSON shapes described in contract/openapi.yaml.
import type { components } from '@darkfab/contract/schema';
import { rows, parse } from './db.ts';
import { assigneeView } from './engine/assignees.ts';
import { aliasesOf } from './project-keys.ts';

type Schemas = components['schemas'];

export function settings(): Schemas['Settings'] {
  return Object.fromEntries(rows('SELECT * FROM settings').map(x => [x.key, parse(x.value, x.value)]));
}

export function projectView(p: any): Schemas['Project'] {
  return { ...p, definition: parse(p.definition, {}), key_aliases: aliasesOf(p.id) };
}

/** Ticket as listed in GET /state (check_config stays a JSON string there). */
export function ticketListView(t: any): Schemas['Ticket'] {
  return {
    ...t,
    ...assigneeView(t),
    role_models: parse(t.role_models, {}),
    agent_assignments: parse(t.agent_assignments, {}),
    review_agents: parse(t.review_agents, '[]'),
    required_capabilities: parse(t.required_capabilities, {})
  };
}

export function runView(r: any): Schemas['Run'] {
  return { ...r, snapshot: parse(r.snapshot, {}), result: parse(r.result, {}) };
}

export function normalizedAgent(value: any) {
  const roles = [...new Set([...(value.roles || []), ...(value.role ? [value.role] : [])])];
  return { ...value, role: roles[0] || '', roles };
}

export function agentView(a: any): Schemas['AgentProfile'] {
  return normalizedAgent({
    ...a,
    roles: parse(a.roles || '[]', []),
    enabled: Boolean(a.enabled),
    permissions: parse(a.permissions, {})
  });
}
