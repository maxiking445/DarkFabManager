import type { FastifyInstance } from 'fastify';
import { body } from '../http.ts';
import { handleMcpMessage } from '../services/mcp-server.ts';

export async function mcpRoutes(app: FastifyInstance) {
  app.get('/mcp', async () => ({ name: 'DarkFab Manager', version: '1.0', transport: 'streamable-http', message: 'Use POST /mcp for JSON-RPC tools' }));

  app.post('/mcp', async (req: any, reply) => {
    const outcome = handleMcpMessage(body(req));
    if (outcome.kind === 'accepted') return reply.code(204).send();
    if (outcome.kind === 'error') return reply.send({ jsonrpc: '2.0', id: outcome.id, error: { code: outcome.code ?? -32603, message: outcome.message } });
    return reply.send({ jsonrpc: '2.0', id: outcome.id, result: outcome.result });
  });
}
