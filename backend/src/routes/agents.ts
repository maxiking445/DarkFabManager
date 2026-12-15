import type { FastifyInstance } from 'fastify';
import { body, params } from '../http.ts';
import { createAgent, deleteAgent, parseProfile, profileId, updateAgent } from '../profiles.ts';
import { profileResponse } from './profile-response.ts';

export async function agentRoutes(app: FastifyInstance) {
  app.post('/api/agents', async (req, reply) => profileResponse(reply, () => createAgent(body(req)), 201));
  app.put('/api/agents/:id', async (req, reply) => profileResponse(reply, () => {
    updateAgent(parseProfile(profileId, params(req)), body(req));
    return { ok: true };
  }));
  app.delete('/api/agents/:id', async (req, reply) => profileResponse(reply, () => deleteAgent(parseProfile(profileId, params(req)))));
}
