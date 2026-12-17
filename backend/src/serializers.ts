// Maps database rows to the JSON shapes described in contract/openapi.yaml.
import type { components } from '@darkfab/contract/schema';
import { row, rows, parse } from './db.ts';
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

/** Scheduled job with its latest actual run, read from the whole run history. */
export function jobView(j: any): Schemas['ScheduledJob'] {
  const last = row('SELECT id,status,result,started_at FROM runs WHERE job_id=? AND started_at IS NOT NULL ORDER BY started_at DESC,id DESC LIMIT 1', j.id);
  return {
    ...j,
    last_run: last ? { id: last.id, status: last.status, outcome: parse<any>(last.result, {}).outcome ?? null, started_at: last.started_at } : null,
    queued: !!row("SELECT 1 FROM runs WHERE job_id=? AND status='queued'", j.id)
  };
}

export function runSummaryView(r: any): Schemas['RunSummary'] {
  return { ...r, result: parse(r.result, {}) };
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
