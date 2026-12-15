import { z } from 'zod';
import {
  agentFields, createAgent, createRole, deleteAgent, deleteRole, getAgent, getRole, listAgents, listRoles,
  parseProfile, profileId, roleCreateFields, roleKey, roleUpdateFields, updateAgent, updateRole,
} from './profiles.ts';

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
const agentPatch = agentFields.partial().extend(agentIdentity.shape);
const rolePatch = roleUpdateFields.extend(roleIdentity.shape);

function mcpAgent({ role: _legacyRole, ...agent }: ReturnType<typeof getAgent>) {
  return agent;
}

export const profileTools = new Map(Object.entries({
  list_agents: tool('List DarkFab agent profiles with their IDs and roles', empty, () => listAgents().map(mcpAgent)),
  get_agent: tool('Inspect an agent profile by ID', agentIdentity, ({ id }) => mcpAgent(getAgent(id))),
  create_agent: tool('Create an agent profile. Set roles using existing role catalog keys.', agentFields, createAgent),
  update_agent: tool('Update the supplied fields of an existing agent profile', agentPatch, ({ id, ...fields }) =>
    updateAgent(id, { ...mcpAgent(getAgent(id)), ...fields })),
  delete_agent: tool('Delete an agent profile. Agents referenced by tickets or schedules cannot be deleted.', agentIdentity, ({ id }) => deleteAgent(id)),
  list_roles: tool('List roles with their stable keys and global instructions', empty, listRoles),
  get_role: tool('Inspect a role, including global instructions and project overrides', roleIdentity, ({ key }) => getRole(key)),
  create_role: tool('Create a role with optional global instructions', roleCreateFields, createRole),
  update_role: tool('Update role metadata or instructions. Set project_id to edit instructions for one project.', rolePatch, ({ key, ...fields }) => updateRole(key, fields)),
  delete_role: tool('Delete a custom role and its instructions in all scopes. Roles assigned to agents cannot be deleted.', roleIdentity, ({ key }) => deleteRole(key)),
}));

export const profileToolDefinitions = [...profileTools].map(([name, { description, inputSchema }]) => ({
  name,
  description,
  inputSchema,
}));
