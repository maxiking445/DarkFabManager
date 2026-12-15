import type { FastifyInstance } from 'fastify';
import { command } from '../process.ts';
import { ensureManagedClone, managedRepoPath } from '../repositories.ts';
import { startLogin, loginStatus } from '../auth.ts';
import { setupMcp } from '../mcp-setup.ts';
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
    try { return { id: startLogin(String(req.params.provider)) }; } catch (e) { return bad(reply, String(e)); }
  });

  app.get('/api/login/:id', async (req: any, reply) =>
    loginStatus(String(req.params.id)) || bad(reply, 'Login session not found', 404));

  app.post('/api/mcp/setup', async (req: any, reply) => {
    const provider = body(req).provider;
    if (!['codex', 'claude'].includes(provider)) return bad(reply, 'Unsupported provider');
    return setupMcp(provider);
  });
}
