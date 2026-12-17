import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { body, respond } from '../http.ts';
import { updateSettings } from '../services/system.ts';
import {
  createRole, deleteRole, parseProfile, resetRoleInstructions, roleKey, updateRole, updateRoleInstructions,
} from '../profiles.ts';

/** Role catalog, role prompts and global manager settings. */
export async function configurationRoutes(app: FastifyInstance) {
  type RoleRequest = { Params: { role: string; project: string } };
  app.post('/api/roles/catalog', async (req, reply) => respond(reply, () => createRole(body(req))));
  app.put<{ Params: { role: string } }>('/api/roles/catalog/:role', async (req, reply) =>
    respond(reply, () => updateRole(parseProfile(roleKey, req.params.role), body(req))));
  app.delete<{ Params: { role: string } }>('/api/roles/catalog/:role', async (req, reply) =>
    respond(reply, () => deleteRole(parseProfile(roleKey, req.params.role))));
  app.put<RoleRequest>('/api/roles/:role/:project', async (req, reply) => respond(reply, () => {
    updateRoleInstructions(parseProfile(roleKey, req.params.role), Number(req.params.project), body(req));
    return { ok: true };
  }));
  app.post<RoleRequest>('/api/roles/:role/:project/reset', async (req, reply) => respond(reply, () =>
    resetRoleInstructions(parseProfile(roleKey, req.params.role), parseProfile(z.int().nonnegative(), Number(req.params.project)))));

  app.put('/api/settings', async (req, reply) => respond(reply, () => updateSettings(body(req))));
}
