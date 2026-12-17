import { z } from 'zod';
import {
  agentFields, createAgent, createRole, deleteAgent, deleteRole, getAgent, getRole, listAgents, listRoles,
  parseProfile, profileId, roleCreateFields, roleKey, roleUpdateFields, updateAgent, updateRole,
} from './profiles.ts';
import { keepHidden, safeAgent, safePermissions, safeRole } from './services/mcp-views.ts';

function tool<T extends z.ZodType>(description: string, schema: T, execute: (input: z.output<T>) => unknown) {
  return {
    description,
    inputSchema: z.toJSONSchema(schema, { io: 'input' }),
    call: (input: unknown) => execute(parseProfile(schema, input)),
  };
}

const empty = z.strictObject({});
const agentIdentity = z.strictObject({ id: profileId });
const roleIdentity = z.strictObject({ key: roleKey });
const confirm = z.literal(true).describe('Must be true: confirms an operation that cannot be undone.');
const agentPatch = agentFields.partial().extend(agentIdentity.shape);
const rolePatch = roleUpdateFields.extend(roleIdentity.shape);

/** The stored profile as the base of a partial update. The legacy `role` would undo a change of `roles`. */
function mergeBase({ role: _legacyRole, ...agent }: ReturnType<typeof getAgent>) {
  return agent;
}

export const profileTools = new Map(Object.entries({
  list_agents: tool('List DarkFab agent profiles with their IDs and roles', empty, () => listAgents().map(safeAgent)),
  get_agent: tool('Inspect an agent profile by ID', agentIdentity, ({ id }) => safeAgent(getAgent(id))),
  create_agent: tool('Create an agent profile. Set roles using existing role catalog keys.', agentFields, createAgent),
  update_agent: tool('Update the supplied fields of an existing agent profile', agentPatch, ({ id, ...fields }) => {
    const current = mergeBase(getAgent(id));
    if (fields.permissions) fields.permissions = keepHidden(safePermissions, current.permissions, fields.permissions);
    return updateAgent(id, { ...current, ...fields });
  }),
  delete_agent: tool('Delete an agent profile. Agents referenced by tickets or schedules cannot be deleted.', agentIdentity.extend({ confirm }), ({ id }) => deleteAgent(id)),
  list_roles: tool('List roles with their stable keys (instructions are not returned)', empty, () => listRoles().map(safeRole)),
  get_role: tool('Inspect a role and which projects override its instructions (instruction texts are not returned)', roleIdentity, ({ key }) => safeRole(getRole(key))),
  create_role: tool('Create a role with optional global instructions', roleCreateFields, createRole),
  update_role: tool('Update role metadata or instructions. Set project_id to edit instructions for one project.', rolePatch, ({ key, ...fields }) => updateRole(key, fields)),
  delete_role: tool('Delete a custom role and its instructions in all scopes. Roles assigned to agents cannot be deleted.', roleIdentity.extend({ confirm }), ({ key }) => deleteRole(key)),
}));
