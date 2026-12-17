import type { FastifyInstance } from 'fastify';
import { row, rows } from '../db.ts';
import { cancel, publish, queue, triggerJob } from '../engine/index.ts';
import { QUEUE_GROUPS, reorderQueue } from '../engine/queue-order.ts';
import { bad, body, params } from '../http.ts';
import { runHistorySchema } from '../schemas.ts';
import { runSummaryView } from '../serializers.ts';
import { RUN_SUMMARY, runHistory } from '../services/run-history.ts';

export async function runRoutes(app: FastifyInstance) {
  app.get('/api/runs', async (req: any, reply) => {
    const parsed = runHistorySchema.safeParse(req.query);
    if (!parsed.success) return bad(reply, 'Invalid run filter');
    return runHistory(parsed.data);
  });

  app.get('/api/runs/:id', async (req: any, reply) => {
    const record = row(`SELECT ${RUN_SUMMARY} FROM runs WHERE id=?`, params(req));
    return record ? runSummaryView(record) : bad(reply, 'Run unavailable', 404);
  });

  app.get('/api/queue', async () => queue());

  app.put('/api/queue/:status', async (req: any, reply) => {
    const status = QUEUE_GROUPS.find(([name]) => name === req.params.status)?.[0];
    const { ids, version } = body(req);
    if (!status) return bad(reply, 'Unknown queue', 404);
    if (!Array.isArray(ids) || !ids.every(Number.isInteger) || typeof version !== 'string') return bad(reply, 'ids and version are required');
    if (!reorderQueue(status, ids, version)) return bad(reply, 'The queue changed in the meantime. Reorder the updated list.', 409);
    publish('ticket', {});
    return queue();
  });

  app.get('/api/runs/:id/events', async (req: any) => rows('SELECT * FROM events WHERE run_id=? ORDER BY id', params(req)));

  app.post('/api/runs/:id/cancel', async (req: any, reply) =>
    cancel(params(req)) ? { ok: true } : bad(reply, 'Run is not active', 404));

  app.post('/api/jobs/:id/run', async (req: any, reply) => {
    const result = triggerJob(params(req));
    if ('error' in result && result.error) return bad(reply, result.error, result.status);
    return reply.code(202).send(result);
  });
}
