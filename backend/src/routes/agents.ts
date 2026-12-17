import type { FastifyInstance } from 'fastify';
import { body, params, respond } from '../http.ts';
import { createAgent, deleteAgent, parseProfile, profileId, updateAgent } from '../profiles.ts';

export async function agentRoutes(app: FastifyInstance) {
  app.post('/api/agents', async (req, reply) => respond(reply, () => createAgent(body(req)), 201));
  app.put('/api/agents/:id', async (req, reply) => respond(reply, () => {
    updateAgent(parseProfile(profileId, params(req)), body(req));
    return { ok: true };
  }));
  app.delete('/api/agents/:id', async (req, reply) => respond(reply, () => deleteAgent(parseProfile(profileId, params(req)))));
}
