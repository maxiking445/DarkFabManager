import type { FastifyInstance, FastifyReply } from 'fastify';
import { body } from '../http.ts';
import { authenticate, CLIENT_TOKEN_VARIABLE } from '../services/mcp-auth.ts';
import { handleMcpMessage } from '../services/mcp-server.ts';

const unauthorized = (reply: FastifyReply) => reply.code(401).header('www-authenticate', 'Bearer').send({
  jsonrpc: '2.0', id: null,
  error: { code: -32001, message: `Authentication required: send "Authorization: Bearer <${CLIENT_TOKEN_VARIABLE}>"` }
});

export async function mcpRoutes(app: FastifyInstance) {
  app.get('/mcp', async (req, reply) => authenticate(req.headers.authorization)
    ? { name: 'DarkFab Manager', version: '1.0', transport: 'streamable-http', message: 'Use POST /mcp for JSON-RPC tools' }
    : unauthorized(reply));

  app.post('/mcp', async (req, reply) => {
    const scope = authenticate(req.headers.authorization);
    if (!scope) return unauthorized(reply);
    const outcome = await handleMcpMessage(body(req), { scope, log: req.log });
    if (outcome.kind === 'accepted') return reply.code(204).send();
    if (outcome.kind === 'error') return reply.send({ jsonrpc: '2.0', id: outcome.id, error: { code: outcome.code, message: outcome.message } });
    return reply.send({ jsonrpc: '2.0', id: outcome.id, result: outcome.result });
  });
}
