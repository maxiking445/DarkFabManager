// Scheduled job operations, shared by the HTTP routes and the MCP tools.
import { row, rows, run } from '../db.ts';
import { z } from 'zod';
import { jobError, jobSchema } from '../schemas.ts';
import { nextRun } from '../engine/cron-jobs.ts';
import { triggerJob } from '../engine/index.ts';
import { jobView } from '../serializers.ts';
import { fail } from './errors.ts';

const isEnabled = (value: unknown) => (value === false || value === 0 ? 0 : 1);
const requireJob = (id: number) => row('SELECT * FROM scheduled_jobs WHERE id=?', id) ?? fail('Schedule not found', 404);

function parseJob(input: unknown) {
  const parsed = jobSchema.safeParse(input);
  if (!parsed.success) fail(jobError(parsed.error));
  return parsed.data;
}

export const listJobs = () => rows('SELECT * FROM scheduled_jobs ORDER BY id').map(jobView);

export function createJob(input: unknown) {
  const j = parseJob(input);
  if (j.scope === 'project' && !j.project_id) fail('Project required for project scope');
  if (j.project_id && !row('SELECT 1 FROM projects WHERE id=?', j.project_id) || j.agent_id && !row('SELECT 1 FROM agent_profiles WHERE id=?', j.agent_id)) fail('Project or agent not found');
  const id = run('INSERT INTO scheduled_jobs(project_id,agent_id,title,instructions,utc_time,timezone,enabled,scope,cron,next_run) VALUES (?,?,?,?,?,?,?,?,?,?)', j.project_id ?? null, j.agent_id ?? null, j.title, j.instructions, j.utc_time, j.timezone, isEnabled(j.enabled), j.scope, j.cron, nextRun(j));
  return { id: Number(id.lastInsertRowid) };
}

export function updateJob(id: number, input: unknown) {
  const j = parseJob(input);
  const old = requireJob(id);
  // Keep a pending occurrence unless the timing changes or the job is switched on again.
  const keep = old.next_run && old.cron === j.cron && old.timezone === j.timezone && (old.enabled || !isEnabled(j.enabled));
  run('UPDATE scheduled_jobs SET next_run=?,cron=? WHERE id=?', keep ? old.next_run : nextRun(j), j.cron, old.id);
  run('UPDATE scheduled_jobs SET project_id=?,agent_id=?,title=?,instructions=?,utc_time=?,timezone=?,enabled=?,scope=? WHERE id=?', j.project_id ?? null, j.agent_id ?? null, j.title, j.instructions, j.utc_time, j.timezone, isEnabled(j.enabled), j.scope, id);
  return { ok: true };
}

/** Partial update: the supplied fields are merged into the current schedule, which is then validated as a whole. */
export function patchJob(id: number, patch: Record<string, unknown>) {
  const current = requireJob(id);
  const fields = ['project_id', 'agent_id', 'scope', 'title', 'instructions', 'utc_time', 'cron', 'timezone', 'enabled'];
  return updateJob(id, { ...Object.fromEntries(fields.map(key => [key, current[key]])), ...patch });
}

export function setJobEnabled(id: number, input: unknown) {
  const parsed = z.object({ enabled: z.boolean() }).safeParse(input);
  if (!parsed.success) fail('Invalid schedule');
  const old = requireJob(id);
  // Occurrences missed while disabled are not made up.
  if (parsed.data.enabled && !old.enabled) run('UPDATE scheduled_jobs SET next_run=? WHERE id=?', nextRun(old), old.id);
  run('UPDATE scheduled_jobs SET enabled=? WHERE id=?', parsed.data.enabled ? 1 : 0, id);
  return { ok: true };
}

export function runJob(id: number) {
  const result = triggerJob(id);
  if ('error' in result && result.error) fail(result.error, result.status);
  return result;
}
