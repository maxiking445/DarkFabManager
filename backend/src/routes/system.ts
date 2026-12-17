import type { FastifyInstance } from 'fastify';
import { listeners } from '../engine/index.ts';
import { body, respond } from '../http.ts';
import * as system from '../services/system.ts';

export async function systemRoutes(app: FastifyInstance) {
  app.get('/api/health', async () => system.health());
  app.get('/api/state', async (req: any) => system.state(Number(req.query.run) || 0));
  app.put('/api/profile', async (req, reply) => respond(reply, () => system.updateProfile(body(req))));
  app.put('/api/onboarding', async (req, reply) => respond(reply, () => system.updateOnboarding(body(req))));
  app.get('/api/providers', async () => system.providers());
  app.get('/api/providers/:provider/usage', async (req: any, reply) => respond(reply, async () => {
    const usage = await system.usage(String(req.params.provider), req.query.refresh === 'true');
    reply.header('Cache-Control', 'no-store');
    return usage;
  }));
  app.post('/api/providers/:provider/resume', async (req: any) => system.resumeProvider(String(req.params.provider), String(body(req).model ?? '')));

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
