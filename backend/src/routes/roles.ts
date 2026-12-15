import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { run, json, transaction } from '../db.ts';
import { publish, tick } from '../engine/index.ts';
import { refreshQueuedAssignees } from '../engine/assignees.ts';
import { bad, body } from '../http.ts';
import { settingKeys } from '../schemas.ts';
import {
  createRole, deleteRole, parseProfile, resetRoleInstructions, roleKey, updateRole, updateRoleInstructions,
} from '../profiles.ts';
import { profileResponse } from './profile-response.ts';

/** Role catalog, role prompts and global manager settings. */
export async function configurationRoutes(app: FastifyInstance) {
  type RoleRequest = { Params: { role: string; project: string } };
  app.post('/api/roles/catalog', async (req, reply) => profileResponse(reply, () => createRole(body(req))));
  app.put<{ Params: { role: string } }>('/api/roles/catalog/:role', async (req, reply) =>
    profileResponse(reply, () => updateRole(parseProfile(roleKey, req.params.role), body(req))));
  app.delete<{ Params: { role: string } }>('/api/roles/catalog/:role', async (req, reply) =>
    profileResponse(reply, () => deleteRole(parseProfile(roleKey, req.params.role))));
  app.put<RoleRequest>('/api/roles/:role/:project', async (req, reply) => profileResponse(reply, () => {
    updateRoleInstructions(parseProfile(roleKey, req.params.role), Number(req.params.project), body(req));
    return { ok: true };
  }));
  app.post<RoleRequest>('/api/roles/:role/:project/reset', async (req, reply) => profileResponse(reply, () =>
    resetRoleInstructions(parseProfile(roleKey, req.params.role), parseProfile(z.int().nonnegative(), Number(req.params.project)))));

  app.put('/api/settings', async (req: any, reply) => {
    const b = body(req);
    for (const [key, value] of Object.entries(b)) {
      if (!settingKeys.includes(key)) return bad(reply, 'Invalid setting');
      run('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, json(value));
    }
    if (Object.hasOwn(b, 'autoRetryQuota')) transaction(refreshQueuedAssignees);
    publish('settings', {});
    void tick();
    return { ok: true };
  });
}
