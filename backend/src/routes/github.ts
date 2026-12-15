import type { FastifyInstance } from 'fastify';
import { command } from '../process.ts';
import { ensureManagedClone, managedRepoPath } from '../repositories.ts';
import { startLogin, loginStatus, submitCode, cancelLogin } from '../auth.ts';
import { setupMcp, internalMcpStatus, inDocker } from '../mcp-setup.ts';
import { bad, body } from '../http.ts';

/** GitHub CLI access, provider login sessions and MCP registration. */
export async function integrationRoutes(app: FastifyInstance) {
  app.get('/api/github/repos', async (_req: any, reply) => {
    try {
      const result = await command('gh', ['repo', 'list', '--limit', '200', '--json', 'nameWithOwner,isPrivate,description'], process.cwd(), 30000);
      if (result.code) return bad(reply, result.stderr || 'GitHub login required', 401);
      return JSON.parse(result.stdout).map((x: any) => ({ ...x, localPath: managedRepoPath(x.nameWithOwner) }));
    } catch (e) { return bad(reply, String(e), 401); }
  });

  app.post('/api/github/clone', async (req: any, reply) => {
    try {
      const repo = String(body(req).repo || '');
      return { path: await ensureManagedClone(repo), repo };
    } catch (e) { return bad(reply, String(e), 502); }
  });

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

  app.get('/api/mcp/status', async () => ({ docker: inDocker(), internal: internalMcpStatus() }));

  app.post('/api/mcp/setup', async (req: any, reply) => {
    const provider = body(req).provider;
    if (!['codex', 'claude'].includes(provider)) return bad(reply, 'Unsupported provider');
    return setupMcp(provider);
  });
}
