import type { FastifyInstance } from 'fastify';
import { row, run } from '../db.ts';
import { bad, body, params } from '../http.ts';
import { z } from 'zod';
import { jobSchema } from '../schemas.ts';

const isEnabled = (value: unknown) => (value === false || value === 0 ? 0 : 1);

export async function jobRoutes(app: FastifyInstance) {
  app.post('/api/jobs', async (req: any, reply) => {
    const parsed = jobSchema.safeParse(body(req));
    if (!parsed.success) return bad(reply, 'Invalid schedule');
    const j = parsed.data;
    if (j.scope === 'project' && !j.project_id) return bad(reply, 'Project required for project scope');
    if (j.project_id && !row('SELECT 1 FROM projects WHERE id=?', j.project_id) || j.agent_id && !row('SELECT 1 FROM agent_profiles WHERE id=?', j.agent_id)) return bad(reply, 'Project or agent not found');
    const id = run('INSERT INTO scheduled_jobs(project_id,agent_id,title,instructions,utc_time,timezone,enabled,scope) VALUES (?,?,?,?,?,?,?,?)', j.project_id ?? null, j.agent_id ?? null, j.title, j.instructions, j.utc_time, j.timezone, isEnabled(j.enabled), j.scope);
    return reply.code(201).send({ id: Number(id.lastInsertRowid) });
  });

  app.put('/api/jobs/:id', async (req: any, reply) => {
    const parsed = jobSchema.safeParse(body(req));
    if (!parsed.success) return bad(reply, 'Invalid schedule');
    const j = parsed.data;
    if (!row('SELECT 1 FROM scheduled_jobs WHERE id=?', params(req))) return bad(reply, 'Schedule not found', 404);
    run('UPDATE scheduled_jobs SET project_id=?,agent_id=?,title=?,instructions=?,utc_time=?,timezone=?,enabled=?,scope=? WHERE id=?', j.project_id ?? null, j.agent_id ?? null, j.title, j.instructions, j.utc_time, j.timezone, isEnabled(j.enabled), j.scope, params(req));
    return { ok: true };
  });

  app.patch('/api/jobs/:id/enabled', async (req: any, reply) => {
    const parsed = z.object({ enabled: z.boolean() }).safeParse(body(req));
    if (!parsed.success) return bad(reply, 'Invalid schedule');
    if (!row('SELECT 1 FROM scheduled_jobs WHERE id=?', params(req))) return bad(reply, 'Schedule not found', 404);
    run('UPDATE scheduled_jobs SET enabled=? WHERE id=?', parsed.data.enabled ? 1 : 0, params(req));
    return { ok: true };
  });
}
