import type { FastifyInstance } from 'fastify';
import { row, rows } from '../db.ts';
import { cancel, queue, triggerJob } from '../engine/index.ts';
import { bad, params } from '../http.ts';

export async function runRoutes(app: FastifyInstance) {
  app.get('/api/runs/:id', async (req: any, reply) =>
    row('SELECT id,ticket_id,role,provider,model,status FROM runs WHERE id=?', params(req)) ?? bad(reply, 'Run unavailable', 404));

  app.get('/api/queue', async () => queue());

  app.get('/api/runs/:id/events', async (req: any) => rows('SELECT * FROM events WHERE run_id=? ORDER BY id', params(req)));

  app.post('/api/runs/:id/cancel', async (req: any, reply) =>
    cancel(params(req)) ? { ok: true } : bad(reply, 'Run is not active', 404));

  app.post('/api/jobs/:id/run', async (req: any, reply) => {
    const result = triggerJob(params(req));
    if ('error' in result && result.error) return bad(reply, result.error, result.status);
    return reply.code(202).send(result);
  });
}
