import type { FastifyInstance } from 'fastify';
import { body, params, respond } from '../http.ts';
import { runJob } from '../services/jobs.ts';
import * as runs from '../services/runs.ts';

export async function runRoutes(app: FastifyInstance) {
  app.get('/api/runs', async (req, reply) => respond(reply, () => runs.listRuns(req.query)));
  app.get('/api/runs/:id', async (req, reply) => respond(reply, () => runs.getRun(params(req))));
  app.get('/api/queue', async () => runs.getQueue());
  app.put('/api/queue/:status', async (req: any, reply) => respond(reply, () => runs.reorder(req.params.status, body(req))));
  app.get('/api/runs/:id/events', async req => runs.getRunEvents(params(req)));
  app.post('/api/runs/:id/cancel', async (req, reply) => respond(reply, () => runs.cancelRun(params(req))));
  app.post('/api/jobs/:id/run', async (req, reply) => respond(reply, () => runJob(params(req)), 202));
}
