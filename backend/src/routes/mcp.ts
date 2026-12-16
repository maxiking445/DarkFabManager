import type { FastifyInstance } from 'fastify';
import { body } from '../http.ts';
import { handleMcpMessage } from '../services/mcp-server.ts';
import { WorkflowError, type Api } from '../services/mcp-tools.ts';

export async function mcpRoutes(app: FastifyInstance) {
  app.get('/mcp', async () => ({ name: 'DarkFab Manager', version: '1.0', transport: 'streamable-http', message: 'Use POST /mcp for JSON-RPC tools' }));

  // Tools use the same routes as the UI, so both apply identical validation and workflow rules.
  const api: Api = async (method, url, payload) => {
    const response = await app.inject({ method, url, payload: payload as any });
    if (response.statusCode >= 500 && response.statusCode !== 502) throw Error('Internal error');
    const value = response.json();
    if (response.statusCode >= 400) throw new WorkflowError(value.error ?? value.message ?? 'Request failed');
    return value;
  };

  app.post('/mcp', async (req: any, reply) => {
    const outcome = await handleMcpMessage(body(req), req.headers.authorization, api);
    if (outcome.kind === 'accepted') return reply.code(204).send();
    if (outcome.kind === 'error') return reply.send({ jsonrpc: '2.0', id: outcome.id, error: { code: outcome.code, message: outcome.message } });
    return reply.send({ jsonrpc: '2.0', id: outcome.id, result: outcome.result });
  });
}
