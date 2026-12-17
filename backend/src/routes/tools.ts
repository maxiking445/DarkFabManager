import type { FastifyInstance } from 'fastify';
import { bad, body } from '../http.ts';
import { findTool, isMcpProvider } from '../tool-catalog.ts';
import { applyTool, listTools, setToolSwitch } from '../tool-links.ts';

/** The MCP tool catalog and its provider links (Settings → Tools). */
export async function toolRoutes(app: FastifyInstance) {
  app.get('/api/tools', async () => listTools());

  app.put('/api/tools/:tool', async (req: any, reply) => {
    const tool = findTool(req.params.tool), { enabled } = body(req);
    if (!tool) return bad(reply, 'Unknown tool', 404);
    if (typeof enabled !== 'boolean') return bad(reply, 'enabled must be true or false');
    return setToolSwitch(tool, '', enabled);
  });

  app.put('/api/tools/:tool/providers/:provider', async (req: any, reply) => {
    const tool = findTool(req.params.tool), provider = String(req.params.provider), { enabled } = body(req);
    if (!tool) return bad(reply, 'Unknown tool', 404);
    if (!isMcpProvider(provider)) return bad(reply, 'This provider does not support MCP tools');
    if (typeof enabled !== 'boolean') return bad(reply, 'enabled must be true or false');
    return setToolSwitch(tool, provider, enabled);
  });

  app.post('/api/tools/:tool/apply', async (req: any, reply) => {
    const tool = findTool(req.params.tool);
    return tool ? applyTool(tool) : bad(reply, 'Unknown tool', 404);
  });
}
