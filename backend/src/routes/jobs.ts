import type { FastifyInstance } from 'fastify';
import { row, run } from '../db.ts';
import { bad, body, params } from '../http.ts';
import { z } from 'zod';
import { jobError, jobSchema } from '../schemas.ts';
import { nextRun } from '../engine/cron-jobs.ts';

const isEnabled = (value: unknown) => (value === false || value === 0 ? 0 : 1);

export async function jobRoutes(app: FastifyInstance) {
  app.post('/api/jobs', async (req: any, reply) => {
    const parsed = jobSchema.safeParse(body(req));
    if (!parsed.success) return bad(reply, jobError(parsed.error));
    const j = parsed.data;
    if (j.scope === 'project' && !j.project_id) return bad(reply, 'Project required for project scope');
    if (j.project_id && !row('SELECT 1 FROM projects WHERE id=?', j.project_id) || j.agent_id && !row('SELECT 1 FROM agent_profiles WHERE id=?', j.agent_id)) return bad(reply, 'Project or agent not found');
    const id = run('INSERT INTO scheduled_jobs(project_id,agent_id,title,instructions,utc_time,timezone,enabled,scope,cron,next_run) VALUES (?,?,?,?,?,?,?,?,?,?)', j.project_id ?? null, j.agent_id ?? null, j.title, j.instructions, j.utc_time, j.timezone, isEnabled(j.enabled), j.scope, j.cron, nextRun(j));
    return reply.code(201).send({ id: Number(id.lastInsertRowid) });
  });

  app.put('/api/jobs/:id', async (req: any, reply) => {
    const parsed = jobSchema.safeParse(body(req));
    if (!parsed.success) return bad(reply, jobError(parsed.error));
    const j = parsed.data;
    const old = row('SELECT * FROM scheduled_jobs WHERE id=?', params(req));
    if (!old) return bad(reply, 'Schedule not found', 404);
    // Keep a pending occurrence unless the timing changes or the job is switched on again.
    const keep = old.next_run && old.cron === j.cron && old.timezone === j.timezone && (old.enabled || !isEnabled(j.enabled));
    run('UPDATE scheduled_jobs SET next_run=?,cron=? WHERE id=?', keep ? old.next_run : nextRun(j), j.cron, old.id);
    run('UPDATE scheduled_jobs SET project_id=?,agent_id=?,title=?,instructions=?,utc_time=?,timezone=?,enabled=?,scope=? WHERE id=?', j.project_id ?? null, j.agent_id ?? null, j.title, j.instructions, j.utc_time, j.timezone, isEnabled(j.enabled), j.scope, params(req));
    return { ok: true };
  });

  app.patch('/api/jobs/:id/enabled', async (req: any, reply) => {
    const parsed = z.object({ enabled: z.boolean() }).safeParse(body(req));
    if (!parsed.success) return bad(reply, 'Invalid schedule');
    const old = row('SELECT * FROM scheduled_jobs WHERE id=?', params(req));
    if (!old) return bad(reply, 'Schedule not found', 404);
    // Occurrences missed while disabled are not made up.
    if (parsed.data.enabled && !old.enabled) run('UPDATE scheduled_jobs SET next_run=? WHERE id=?', nextRun(old), old.id);
    run('UPDATE scheduled_jobs SET enabled=? WHERE id=?', parsed.data.enabled ? 1 : 0, params(req));
    return { ok: true };
  });
}
