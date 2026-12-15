import type { FastifyInstance } from 'fastify';
import { rows } from '../db.ts';
import { availability } from '../agents.ts';
import { listeners } from '../engine/index.ts';
import { agentView, projectView, runView, settings, ticketListView } from '../serializers.ts';

export async function systemRoutes(app: FastifyInstance) {
  app.get('/api/health', async () => ({ ok: true }));

  app.get('/api/state', async (req: any) => ({
    projects: rows('SELECT * FROM projects ORDER BY id DESC').map(projectView),
    tickets: rows('SELECT * FROM tickets ORDER BY priority,id').map(ticketListView),
    settings: settings(),
    roles: rows('SELECT * FROM role_profiles'),
    roleCatalog: rows('SELECT * FROM role_catalog ORDER BY key'),
    agents: rows('SELECT * FROM agent_profiles ORDER BY id').map(agentView),
    jobs: rows('SELECT * FROM scheduled_jobs ORDER BY id'),
    // The latest 100 runs plus the run named by ?run=, so a link to an older run can show it.
    runs: rows('SELECT * FROM (SELECT * FROM runs ORDER BY id DESC LIMIT 100) UNION SELECT * FROM runs WHERE id=? ORDER BY id DESC', Number(req.query.run) || 0).map(runView)
  }));

  app.get('/api/providers', async () => availability());

  // Server-sent events: live run output and "something changed" pings.
  app.get('/api/events', async (_req, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    const listener = (data: any) => reply.raw.write(`data: ${JSON.stringify(data)}\n\n`);
    listeners.add(listener);
    const heartbeat = setInterval(() => reply.raw.write(': keepalive\n\n'), 20000);
    reply.raw.on('close', () => { clearInterval(heartbeat); listeners.delete(listener); });
  });
}
