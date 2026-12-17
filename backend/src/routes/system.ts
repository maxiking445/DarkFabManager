import type { FastifyInstance } from 'fastify';
import { rows } from '../db.ts';
import { listAgents } from '../profiles.ts';
import { availability } from '../agents.ts';
import { listeners, resumeAll, tick } from '../engine/index.ts';
import { cooldowns, retryCooldown } from '../engine/cooldown.ts';
import { AGENT_PROVIDERS, providerDisabled, setProviderEnabled } from '../engine/providers.ts';
import { bad, body } from '../http.ts';
import { jobView, projectView, runView, settings, ticketListView } from '../serializers.ts';
import { saveUserProfile, userProfile, userProfileSchema } from '../user-profile.ts';
import { publish } from '../engine/events.ts';
import { isUsageProvider, providerUsage } from '../services/provider-usage.ts';
import { onboarding, onboardingSchema, saveOnboarding } from '../onboarding.ts';

export async function systemRoutes(app: FastifyInstance) {
  app.get('/api/health', async () => ({ ok: true }));

  app.get('/api/state', async (req: any) => ({
    profile: userProfile(),
    onboarding: onboarding(),
    projects: rows('SELECT * FROM projects ORDER BY id DESC').map(projectView),
    tickets: rows('SELECT * FROM tickets ORDER BY id').map(ticketListView),
    settings: settings(),
    roles: rows('SELECT * FROM role_profiles'),
    roleCatalog: rows('SELECT * FROM role_catalog ORDER BY key'),
    agents: listAgents(),
    jobs: rows('SELECT * FROM scheduled_jobs ORDER BY id').map(jobView),
    // The latest 100 runs, every running one (board cards show them) and the run named by ?run=, so a link to an older run can show it.
    runs: rows("SELECT * FROM (SELECT * FROM runs ORDER BY id DESC LIMIT 100) UNION SELECT * FROM runs WHERE status='running' OR id=? ORDER BY id DESC", Number(req.query.run) || 0).map(runView)
  }));

  app.put('/api/profile', async (req, reply) => {
    const parsed = userProfileSchema.safeParse(body(req));
    if (!parsed.success) return bad(reply, 'Enter a name and choose a supported profile picture up to 256 KB');
    const profile = { name: parsed.data.name, avatar: parsed.data.avatar ?? userProfile()?.avatar ?? '' };
    saveUserProfile(profile);
    publish('profile', {});
    return profile;
  });

  app.put('/api/onboarding', async (req, reply) => {
    const parsed = onboardingSchema.safeParse(body(req));
    if (!parsed.success) return bad(reply, 'Invalid setup progress');
    const saved = saveOnboarding(parsed.data);
    publish('onboarding', {});
    return saved;
  });

  app.get('/api/providers', async () => {
    const result = await availability();
    for (const { provider, ...pause } of cooldowns()) {
      if (result[provider]) (result[provider].paused ??= []).push(pause);
    }
    for (const provider of AGENT_PROVIDERS) {
      if (result[provider]) result[provider].enabled = !providerDisabled(provider);
    }
    return result;
  });

  app.put('/api/providers/:provider/enabled', async (req: any, reply) => {
    const provider = String(req.params.provider), { enabled } = body(req);
    if (!AGENT_PROVIDERS.includes(provider)) return bad(reply, 'This provider cannot be switched', 404);
    if (typeof enabled !== 'boolean') return bad(reply, 'enabled must be true or false');
    setProviderEnabled(provider, enabled);
    publish('ticket', {});
    if (enabled) void tick();
    return { ok: true };
  });

  app.get('/api/providers/:provider/usage', async (req: any, reply) => {
    const provider = String(req.params.provider);
    if (!isUsageProvider(provider)) return bad(reply, 'Unknown provider', 404);
    reply.header('Cache-Control', 'no-store');
    return providerUsage(provider, req.query.refresh === 'true');
  });

  app.post('/api/providers/:provider/resume', async (req: any, reply) => {
    const provider = String(req.params.provider);
    if (providerDisabled(provider)) return bad(reply, 'Enable the provider before retrying', 409);
    retryCooldown(provider, String(body(req).model ?? ''));
    publish('ticket', {});
    void tick();
    return { ok: true };
  });

  app.post('/api/workers/resume', async () => {
    const result = resumeAll();
    publish('ticket', {});
    return result;
  });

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
