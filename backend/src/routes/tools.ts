import type { FastifyInstance } from 'fastify';
import { body, respond } from '../http.ts';
import * as tools from '../services/tools.ts';

/** The MCP tool catalog and its provider links (Settings → Tools). */
export async function toolRoutes(app: FastifyInstance) {
  app.get('/api/tools', async () => tools.list());
  app.put('/api/tools/:tool', async (req: any, reply) =>
    respond(reply, () => tools.setEnabled(req.params.tool, body(req).enabled)));
  app.put('/api/tools/:tool/providers/:provider', async (req: any, reply) =>
    respond(reply, () => tools.setProviderEnabled(req.params.tool, String(req.params.provider), body(req).enabled)));
  app.post('/api/tools/:tool/apply', async (req: any, reply) => respond(reply, () => tools.apply(req.params.tool)));
}
