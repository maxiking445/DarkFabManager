import type { FastifyInstance } from 'fastify';
import { startLogin, loginStatus, submitCode, cancelLogin } from '../auth.ts';
import { bad, body, respond } from '../http.ts';
import * as integrations from '../services/integrations.ts';

/** GitHub CLI access, provider login sessions. */
export async function integrationRoutes(app: FastifyInstance) {
  app.get('/api/github/repos', async (_req, reply) => respond(reply, () => integrations.githubRepositories()));
  app.post('/api/github/clone', async (req, reply) => respond(reply, () => integrations.cloneRepository(String(body(req).repo || ''))));

  app.post('/api/login/:provider', async (req: any, reply) => {
    try { return { id: await startLogin(String(req.params.provider)) }; } catch (e) { return bad(reply, String(e)); }
  });

  app.get('/api/login/:id', async (req: any, reply) => {
    reply.header('Cache-Control', 'no-store');
    return loginStatus(req.params.id) || bad(reply, 'Login session not found', 404);
  });

  app.post('/api/login/:id/code', async (req: any, reply) => {
    try { submitCode(req.params.id, body(req).code); return { ok: true }; } catch (e) { return bad(reply, String(e)); }
  });

  app.post('/api/login/:id/cancel', async (req: any, reply) => {
    cancelLogin(req.params.id);
    return loginStatus(req.params.id) || bad(reply, 'Login session not found', 404);
  });
}
