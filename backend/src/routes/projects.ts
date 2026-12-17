import type { FastifyInstance } from 'fastify';
import { body, params, respond } from '../http.ts';
import * as projects from '../services/projects.ts';

export async function projectRoutes(app: FastifyInstance) {
  app.get('/api/inspect', async (req: any, reply) => respond(reply, () => projects.inspectPath(String(req.query.path || ''))));
  app.get('/api/projects/:id/inspect', async (req, reply) => respond(reply, () => projects.buildFiles(params(req))));
  app.post('/api/projects/:id/initialize', async (req, reply) => respond(reply, () => projects.initializeProject(params(req))));
  app.post('/api/projects/:id/analyze', async (req, reply) => respond(reply, () => projects.analyzeProject(params(req))));
  app.get('/api/projects/:id/issues', async (req, reply) => respond(reply, () => projects.listIssues(params(req))));
  app.post('/api/projects/:id/import-issues', async (req, reply) => respond(reply, () => projects.importIssues(params(req))));
  app.post('/api/projects', async (req, reply) => respond(reply, () => projects.createProject(body(req)), 201));
  app.put('/api/projects/:id', async (req, reply) => respond(reply, () => projects.updateProject(params(req), body(req))));
}
