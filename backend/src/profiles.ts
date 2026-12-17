import { ServiceError } from './services/errors.ts';
import { z } from 'zod';
import { roleIconNames } from '@darkfab/contract/role-icons';
import { defaults, json, parse, row, rows, run, transaction } from './db.ts';
import { refreshQueuedAssignees } from './engine/assignees.ts';
import { publish } from './engine/events.ts';
const defaultRoleIcon = 'gears';

export class ProfileError extends ServiceError {
  constructor(message: string, status: 400 | 404 | 409) {
    super(message, status);
  }
}

export function parseProfile<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    const issues = result.error.issues.map(issue => [issue.path.join('.'), issue.message].filter(Boolean).join(': '));
    throw new ProfileError(issues.join('; '), 400);
  }
  return result.data;
}

export const profileId = z.int().positive();
export const agentFields = z.strictObject({
  name: z.string().trim().min(1).max(80),
  roles: z.array(z.string().trim().min(1).max(40)).optional().describe('Role catalog keys. An empty array clears all roles.'),
  provider: z.enum(['', 'codex', 'claude', 'ollama']),
  model: z.string().max(100).optional(),
  avatar: z.enum(['fox', 'owl', 'wolf', 'cat', 'bear', 'rabbit', 'otter', 'raven']).optional(),
  instructions: z.string().optional(),
  capabilities: z.string().optional(),
  permissions: z.record(z.string(), z.unknown()).optional(),
  enabled: z.union([z.boolean(), z.number()]).optional(),
  thinking_level: z.enum(['low', 'medium', 'high', 'xhigh']).optional(),
});

const restAgentFields = z.object({
  ...agentFields.shape,
  role: z.string().trim().max(40).optional(),
});

type AgentFields = z.output<typeof restAgentFields>;

function agentRoles(roles: string[], role?: string) {
  return [...new Set(role ? [...roles, role] : roles)];
}

function readAgent(agent: Record<string, any>) {
  const storedRoles = parse<unknown>(agent.roles, []);
  const roles = agentRoles(Array.isArray(storedRoles) ? storedRoles : [], agent.role);
  return { ...agent, id: Number(agent.id), roles, role: roles[0] || '', permissions: parse(agent.permissions, {}), enabled: Boolean(agent.enabled) };
}

export function listAgents() {
  return rows('SELECT * FROM agent_profiles ORDER BY id').map(readAgent);
}

export function getAgent(id: number) {
  const agent = row('SELECT * FROM agent_profiles WHERE id=?', id);
  if (!agent) throw new ProfileError(`Agent ${id} not found`, 404);
  return readAgent(agent);
}

function agentValues(agent: AgentFields, existingRoles: string[] = []) {
  const roles = agentRoles(agent.roles ?? [], agent.role);
  for (const role of roles) {
    if (!existingRoles.includes(role) && !row('SELECT 1 FROM role_catalog WHERE key=?', role)) {
      throw new ProfileError(`Role "${role}" not found`, 404);
    }
  }
  return [
    agent.name, roles[0] || '', agent.provider, agent.model ?? '', agent.avatar ?? 'fox',
    agent.instructions ?? '', agent.capabilities ?? '', json(agent.permissions ?? {}), json(roles),
    agent.enabled === false || agent.enabled === 0 ? 0 : 1, agent.thinking_level ?? 'medium',
  ];
}

export function createAgent(input: unknown) {
  const agent = parseProfile(restAgentFields, input);
  const result = run(`INSERT INTO agent_profiles
    (name,role,provider,model,avatar,instructions,capabilities,permissions,roles,enabled,thinking_level)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`, ...agentValues(agent));
  refreshQueuedAssignees();
  publish('agent', {});
  return { id: Number(result.lastInsertRowid) };
}

export function updateAgent(id: number, input: unknown) {
  const current = getAgent(id);
  const agent = parseProfile(restAgentFields, input);
  run(`UPDATE agent_profiles SET name=?,role=?,provider=?,model=?,avatar=?,instructions=?,
    capabilities=?,permissions=?,roles=?,enabled=?,thinking_level=? WHERE id=?`, ...agentValues(agent, current.roles), id);
  refreshQueuedAssignees();
  publish('agent', {});
  return { id };
}

export function deleteAgent(id: number) {
  const result = transaction(() => {
    getAgent(id);
    const ticket = row(`SELECT id FROM tickets WHERE EXISTS (
      SELECT 1 FROM json_each(tickets.agent_assignments) WHERE CAST(value AS TEXT)=?
    ) OR EXISTS (
      SELECT 1 FROM json_each(tickets.review_agents) WHERE CAST(value AS TEXT)=?
    ) OR EXISTS (
      SELECT 1 FROM ticket_assignees WHERE ticket_id=tickets.id AND agent_id=?
    ) OR EXISTS (
      SELECT 1 FROM ticket_next_agents WHERE ticket_id=tickets.id AND agent_id=?
    ) ORDER BY id LIMIT 1`, String(id), String(id), id, id);
    if (ticket) throw new ProfileError(`Agent ${id} is referenced by ticket DF-${ticket.id}`, 409);
    const job = row('SELECT id FROM scheduled_jobs WHERE agent_id=? ORDER BY id LIMIT 1', id);
    if (job) throw new ProfileError(`Agent ${id} is referenced by schedule ${job.id}`, 409);
    run('DELETE FROM agent_profiles WHERE id=?', id);
    return { id };
  });
  publish('agent', {});
  return result;
}

const defaultInstructions = 'Define the responsibilities and quality bar for this role.';
const roleKeyPattern = /^[a-z0-9_-]+$/;
const normalizeRoleKey = (key: string) => key.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
export const roleKey = z.string().regex(roleKeyPattern).describe('The stable key from the role catalog.');
const roleFields = {
  name: z.string().trim().min(1),
  icon: z.enum(roleIconNames).optional().describe('Canonical Font Awesome Free Solid icon name without prefix.'),
  instructions: z.string().optional(),
};
export const roleCreateFields = z.strictObject({
  ...roleFields,
  key: z.string().trim().min(1).describe('Role key, normalized to lowercase letters, digits, underscores and hyphens.'),
});
export const roleUpdateFields = z.strictObject({
  ...roleFields,
  name: roleFields.name.optional(),
  project_id: z.int().nonnegative().optional().describe('Instruction scope. Omit or use 0 for global instructions.'),
});
const roleQuery = `SELECT c.key,c.name,c.icon,COALESCE(p.instructions,'') AS instructions
  FROM role_catalog c LEFT JOIN role_profiles p ON p.role=c.key AND p.project_id=0`;

export function listRoles() {
  return rows(`${roleQuery} ORDER BY c.key`);
}

function findRole(key: string) {
  const role = row(`${roleQuery} WHERE c.key=?`, key);
  if (!role) throw new ProfileError(`Role "${key}" not found`, 404);
  return role;
}

export function getRole(key: string) {
  return {
    ...findRole(key),
    project_overrides: rows('SELECT project_id,instructions FROM role_profiles WHERE role=? AND project_id<>0 ORDER BY project_id', key),
  };
}

function saveRoleInstructions(key: string, projectId: number, instructions: string) {
  run(`INSERT INTO role_profiles(role,project_id,instructions) VALUES (?,?,?)
    ON CONFLICT(role,project_id) DO UPDATE SET instructions=excluded.instructions`, key, projectId, instructions);
}

export function createRole(input: unknown) {
  const fields = parseProfile(roleCreateFields, input);
  const key = normalizeRoleKey(fields.key);
  return transaction(() => {
    if (row('SELECT 1 FROM role_catalog WHERE key=?', key)) {
      throw new ProfileError(`Role "${key}" already exists`, 409);
    }
    run('INSERT INTO role_catalog(key,name,icon) VALUES (?,?,?)', key, fields.name, fields.icon ?? defaultRoleIcon);
    saveRoleInstructions(key, 0, fields.instructions ?? defaultInstructions);
    return { key, name: fields.name };
  });
}

export function updateRole(key: string, input: unknown) {
  const fields = parseProfile(roleUpdateFields, input);
  return transaction(() => {
    const role = findRole(key);
    const projectId = fields.project_id ?? 0;
    if (projectId && !row('SELECT 1 FROM projects WHERE id=?', projectId)) {
      throw new ProfileError(`Project ${projectId} not found`, 404);
    }
    if (fields.name !== undefined || fields.icon !== undefined) {
      run('UPDATE role_catalog SET name=?,icon=? WHERE key=?', fields.name ?? role.name, fields.icon ?? role.icon, key);
    }
    if (fields.instructions !== undefined) saveRoleInstructions(key, projectId, fields.instructions);
    return { key };
  });
}

export function updateRoleInstructions(key: string, projectId: number, input: unknown) {
  const fields = parseProfile(z.object({ instructions: z.string() }), input);
  return updateRole(key, { ...fields, project_id: projectId });
}

export function resetRoleInstructions(key: string, projectId: number) {
  findRole(key);
  if (projectId === 0) saveRoleInstructions(key, 0, Object.hasOwn(defaults, key) ? defaults[key] : defaultInstructions);
  else run('DELETE FROM role_profiles WHERE role=? AND project_id=?', key, projectId);
  return { ok: true };
}

export function deleteRole(key: string) {
  return transaction(() => {
    findRole(key);
    if (Object.hasOwn(defaults, key)) throw new ProfileError(`Role "${key}" is a built-in workflow role`, 409);
    const agent = listAgents().find(agent => agent.roles.includes(key));
    if (agent) throw new ProfileError(`Role "${key}" is assigned to agent ${agent.id}`, 409);
    run('DELETE FROM role_profiles WHERE role=?', key);
    run('DELETE FROM role_catalog WHERE key=?', key);
    return { key };
  });
}
