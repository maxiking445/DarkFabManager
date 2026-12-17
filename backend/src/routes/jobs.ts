import type { FastifyInstance } from 'fastify';
import { body, params, respond } from '../http.ts';
import * as jobs from '../services/jobs.ts';

export async function jobRoutes(app: FastifyInstance) {
  app.post('/api/jobs', async (req, reply) => respond(reply, () => jobs.createJob(body(req)), 201));
  app.put('/api/jobs/:id', async (req, reply) => respond(reply, () => jobs.updateJob(params(req), body(req))));
  app.patch('/api/jobs/:id/enabled', async (req, reply) => respond(reply, () => jobs.setJobEnabled(params(req), body(req))));
}
