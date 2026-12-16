// MCP tools for the management operations of the app. Every tool goes through the HTTP route (or profile
// service) the UI uses, so validation and workflow guards exist in one place only. See docs/mcp.md.
import { z } from 'zod';
import { profileTools } from '../profile-tools.ts';
import { profileId, roleKey } from '../profiles.ts';
import { isResumable, settingKeys } from '../schemas.ts';

/** A rejected operation: reported to the client as a tool result with `isError`. */
export class WorkflowError extends Error {
  constructor(message: string, readonly details?: unknown) { super(message); }
}

export type Api = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) => Promise<any>;

export type McpTool = {
  description: string;
  inputSchema: unknown;
  /** Admin tools need the admin bearer token. */
  admin: boolean;
  /** HTTP operations (contract notation) this tool stands for. */
  routes: string[];
  call: (input: unknown, api: Api) => unknown;
};

export class InvalidArguments extends Error {}

type Options = { admin?: boolean; routes: string[] };

function tool<S extends z.ZodRawShape>(description: string, shape: S, options: Options,
  execute: (input: z.output<z.ZodObject<S>>, api: Api) => unknown): McpTool {
  const schema = z.strictObject(shape);
  return {
    description,
    inputSchema: z.toJSONSchema(schema, { io: 'input' }),
    admin: !!options.admin,
    routes: options.routes,
    call(input, api) {
      const parsed = schema.safeParse(input);
      if (!parsed.success) {
        throw new InvalidArguments(parsed.error.issues.map(i => [i.path.join('.'), i.message].filter(Boolean).join(': ')).join('; '));
      }
      return execute(parsed.data as z.output<z.ZodObject<S>>, api);
    },
  };
}

const id = profileId;
const text = z.string();
const record = z.record(z.string(), z.unknown());
const confirm = z.literal(true).describe('Must be true: confirms an operation that cannot be undone.');

// Field types only. Required fields and value rules are enforced by the HTTP route.
const ticketFields = {
  title: text, description: text, acceptance: text, instructions: text, test_instructions: text,
  ticket_type: z.enum(['story', 'bugfix', 'feature']),
  desired_behavior: text, unacceptable_behavior: text,
  agent_assignments: z.record(z.string(), z.number()),
  review_agents: z.array(id),
  required_capabilities: z.record(z.string(), z.array(text)),
  role_models: record, check_config: record,
};
const projectFields = { name: text, repo_path: text, github_repo: text, target_branch: text, definition: record };
const jobFields = {
  project_id: id.nullable(), agent_id: id.nullable(), scope: z.enum(['project', 'global']),
  title: text, instructions: text,
  utc_time: text.describe('Daily time HH:mm; used when cron is empty'),
  cron: text.describe('Five-field cron expression; replaces utc_time. Send "" to return to a daily time.'),
  timezone: text, enabled: z.boolean(),
};

function optional<S extends z.ZodRawShape>(shape: S) {
  return Object.fromEntries(Object.entries(shape).map(([key, value]) => [key, z.optional(value)])) as
    { [K in keyof S]: z.ZodOptional<S[K]> };
}

const pick = (source: Record<string, any>, keys: string[]) => Object.fromEntries(keys.filter(key => key in source).map(key => [key, source[key]]));
const state = (api: Api) => api('GET', '/api/state');
const find = (list: any[], wanted: number, name: string) => {
  const found = list.find(entry => entry.id === wanted);
  if (!found) throw new WorkflowError(`${name} not found`);
  return found;
};

/** Health without CLI output or error text, which may quote account details. */
async function providerHealth(api: Api) {
  const providers = await api('GET', '/api/providers');
  return Object.entries<any>(providers).map(([provider, status]) => ({
    provider, available: status.available, authenticated: status.authenticated, models: status.models,
    paused: (status.paused || []).map(({ model, until, attempts }: any) => ({ model, until, attempts })),
  }));
}

const ticketAction = (description: string, action: string, admin: boolean) =>
  tool(description, { id }, { admin, routes: [`post /api/tickets/{id}/${action}`] },
    ({ id }, api) => api('POST', `/api/tickets/${id}/${action}`));

const managementTools: Record<string, McpTool> = {
  get_health: tool('Check that the manager answers', {}, { routes: ['get /api/health'] }, (_, api) => api('GET', '/api/health')),

  // Projects and repositories
  list_projects: tool('List DarkFab projects', {}, { routes: ['get /api/state'] }, async (_, api) =>
    (await state(api)).projects.map((p: any) => pick(p, ['id', 'name', 'repo_path', 'github_repo', 'target_branch']))),
  get_project: tool('Read one project including its definition', { id }, { routes: ['get /api/state'] }, async ({ id }, api) =>
    find((await state(api)).projects, id, 'Project')),
  create_project: tool('Register a project from a local repository path or a GitHub repository', { ...optional(projectFields), name: text }, { admin: true, routes: ['post /api/projects'] },
    (input, api) => api('POST', '/api/projects', input)),
  update_project: tool('Update the supplied project fields. A supplied definition replaces the whole definition.', { id, ...optional(projectFields) }, { admin: true, routes: ['put /api/projects/{id}'] },
    async ({ id, ...fields }, api) => {
      const current = find((await state(api)).projects, id, 'Project');
      return api('PUT', `/api/projects/${id}`, { ...pick(current, Object.keys(projectFields)), ...fields });
    }),
  inspect_repository: tool('Detect the toolchain of a local repository path', { path: text }, { admin: true, routes: ['get /api/inspect'] },
    ({ path }, api) => api('GET', `/api/inspect?path=${encodeURIComponent(path)}`)),
  list_project_build_files: tool('Names of the build files found in a project repository (contents are not returned)', { id }, { routes: ['get /api/projects/{id}/inspect'] },
    async ({ id }, api) => ({ files: Object.keys(await api('GET', `/api/projects/${id}/inspect`)) })),
  initialize_project: tool('Create the .darkfab folder and import its tickets', { id }, { admin: true, routes: ['post /api/projects/{id}/initialize'] },
    ({ id }, api) => api('POST', `/api/projects/${id}/initialize`)),
  analyze_project: tool('Analyze the repository and create provisional draft tickets', { id }, { admin: true, routes: ['post /api/projects/{id}/analyze'] },
    ({ id }, api) => api('POST', `/api/projects/${id}/analyze`)),
  list_project_issues: tool('List open GitHub issues of a project', { id }, { routes: ['get /api/projects/{id}/issues'] },
    ({ id }, api) => api('GET', `/api/projects/${id}/issues`)),
  import_project_issues: tool('Import open GitHub issues as draft tickets', { id }, { admin: true, routes: ['post /api/projects/{id}/import-issues'] },
    ({ id }, api) => api('POST', `/api/projects/${id}/import-issues`)),
  list_github_repositories: tool('List GitHub repositories visible to the manager', {}, { admin: true, routes: ['get /api/github/repos'] },
    (_, api) => api('GET', '/api/github/repos')),
  clone_github_repository: tool('Clone a GitHub repository (owner/name) into the managed folder', { repo: text }, { admin: true, routes: ['post /api/github/clone'] },
    (input, api) => api('POST', '/api/github/clone', input)),

  // Tickets
  list_tickets: tool('List tickets, optionally by project', { project_id: id.optional() }, { routes: ['get /api/state'] }, async ({ project_id }, api) =>
    (await state(api)).tickets.filter((t: any) => !project_id || t.project_id === project_id)
      .map((t: any) => pick(t, ['id', 'project_id', 'title', 'status', 'flag']))),
  search_tickets: tool('Search tickets across projects by ID, title or project name', { query: text, project_id: id.optional(), current_project_id: id.optional() }, { routes: ['get /api/tickets/search'] },
    ({ query, project_id, current_project_id }, api) => api('GET', `/api/tickets/search?${new URLSearchParams({ q: query, project_id: String(project_id ?? 0), current_project_id: String(current_project_id ?? 0) })}`)),
  get_ticket: tool('Read a ticket with comments, dependencies, links, runs and checks', { id }, { routes: ['get /api/tickets/{id}'] },
    ({ id }, api) => api('GET', `/api/tickets/${id}`)),
  get_ticket_instructions: tool('Preview the instructions an agent role would receive for a ticket', { id, role: z.enum(['clarify', 'implement', 'test', 'review']) }, { routes: ['get /api/tickets/{id}/instructions/{role}'] },
    ({ id, role }, api) => api('GET', `/api/tickets/${id}/instructions/${role}`)),
  create_ticket: tool('Create a draft ticket for an existing project', {
    ...optional(ticketFields), project_id: id, title: text, desired_behavior: text, unacceptable_behavior: text,
  }, { routes: ['post /api/tickets'] }, async (input, api) => ({ ...await api('POST', '/api/tickets', input), status: 'draft' })),
  update_ticket: tool('Update the supplied ticket fields. Raises the revision; a ticket past Draft becomes stale until it is resumed.', { id, ...optional(ticketFields) }, { routes: ['put /api/tickets/{id}'] },
    async ({ id, ...fields }, api) => {
      const current = await api('GET', `/api/tickets/${id}`);
      return api('PUT', `/api/tickets/${id}`, { ...pick(current, Object.keys(ticketFields)), ...fields });
    }),
  delete_ticket: tool('Delete a ticket with its comments and history. Running tickets cannot be deleted.', { id, confirm }, { admin: true, routes: ['delete /api/tickets/{id}'] },
    ({ id }, api) => api('DELETE', `/api/tickets/${id}`)),
  add_comment: tool('Add a comment to a ticket', { id, body: text }, { routes: ['post /api/tickets/{id}/comments'] },
    ({ id, body }, api) => api('POST', `/api/tickets/${id}/comments`, { body })),
  answer_ticket: tool('Answer an open question: add the answer as a comment and resume the ticket', { id, body: text }, { admin: true, routes: ['post /api/tickets/{id}/comments', 'post /api/tickets/{id}/resume'] },
    async ({ id, body }, api) => {
      const ticket = await api('GET', `/api/tickets/${id}`);
      // Checked first so that a ticket which cannot resume does not keep a half-applied answer.
      if (!isResumable(ticket)) throw new WorkflowError('Ticket is not resumable');
      await api('POST', `/api/tickets/${id}/comments`, { body });
      return api('POST', `/api/tickets/${id}/resume`);
    }),
  set_ticket_assignee: tool('Assign a ticket to nobody, a human or an agent', {
    id, kind: z.enum(['unassigned', 'human', 'agent']), agent_id: id.optional(), role: text.optional(),
  }, { routes: ['put /api/tickets/{id}/assignee'] }, ({ id, ...assignee }, api) => api('PUT', `/api/tickets/${id}/assignee`, assignee)),
  link_tickets: tool('Add an informational link between two tickets', { id, ticket_id: id }, { routes: ['post /api/tickets/{id}/links'] },
    ({ id, ticket_id }, api) => api('POST', `/api/tickets/${id}/links`, { ticket_id })),
  unlink_tickets: tool('Remove the link between two tickets', { id, ticket_id: id }, { routes: ['delete /api/tickets/{id}/links/{otherId}'] },
    ({ id, ticket_id }, api) => api('DELETE', `/api/tickets/${id}/links/${ticket_id}`)),
  set_ticket_dependencies: tool('Replace the dependencies of a ticket. Removing one can release waiting work.', { id, ids: z.array(id) }, { admin: true, routes: ['put /api/tickets/{id}/dependencies'] },
    ({ id, ids }, api) => api('PUT', `/api/tickets/${id}/dependencies`, { ids })),
  move_ticket: tool('Move a ticket to another column under the manual move rules', { id, status: text, comment: text.optional() }, { admin: true, routes: ['post /api/tickets/{id}/move'] },
    ({ id, ...move }, api) => api('POST', `/api/tickets/${id}/move`, move)),
  bulk_move_tickets: tool('Move several tickets of one project. Reports each ticket; any failure marks the result as an error.', {
    project_id: id, ids: z.array(id).nonempty(), status: text, comment: text.optional(),
  }, { admin: true, routes: ['post /api/projects/{id}/tickets/move'] }, async ({ project_id, ...move }, api) => {
    const result = await api('POST', `/api/projects/${project_id}/tickets/move`, move);
    const report = { ...result, counts: { moved: result.moved.length, unchanged: result.unchanged.length, failed: result.failed.length } };
    if (result.failed.length) throw new WorkflowError('Some tickets could not be moved', report);
    return report;
  }),
  approve_ticket: ticketAction('Approve a draft ticket so it enters Ready Check', 'approve', true),
  move_ticket_to_top: ticketAction('Give a waiting ticket the highest priority in its queue', 'move-to-top', false),
  resume_ticket: ticketAction('Resume a blocked or paused ticket', 'resume', true),
  pause_ticket: ticketAction('Pause a ticket', 'pause', false),

  // Queue and runs
  get_queue: tool('Read the waiting queues and their versions', {}, { routes: ['get /api/queue'] }, (_, api) => api('GET', '/api/queue')),
  reorder_queue: tool('Reorder one queue; version must match the queue that was read', { status: text, ids: z.array(id), version: text }, { routes: ['put /api/queue/{status}'] },
    ({ status, ...order }, api) => api('PUT', `/api/queue/${encodeURIComponent(status)}`, order)),
  list_runs: tool('List the latest 100 runs, optionally for one ticket', { ticket_id: id.optional() }, { routes: ['get /api/state'] }, async ({ ticket_id }, api) =>
    (await state(api)).runs.filter((r: any) => !ticket_id || r.ticket_id === ticket_id)
      .map((r: any) => pick(r, ['id', 'ticket_id', 'job_id', 'role', 'provider', 'model', 'status', 'started_at', 'ended_at']))),
  get_run: tool('Read the state of one run', { id }, { routes: ['get /api/runs/{id}'] }, ({ id }, api) => api('GET', `/api/runs/${id}`)),
  get_run_events: tool('Read the log events of a run (credentials are redacted)', { id }, { admin: true, routes: ['get /api/runs/{id}/events'] },
    ({ id }, api) => api('GET', `/api/runs/${id}/events`)),
  cancel_run: tool('Cancel an active run', { id, confirm }, { admin: true, routes: ['post /api/runs/{id}/cancel'] },
    ({ id }, api) => api('POST', `/api/runs/${id}/cancel`)),

  // Scheduled jobs
  list_schedules: tool('List scheduled jobs with their last run', {}, { routes: ['get /api/state'] }, async (_, api) => (await state(api)).jobs),
  create_schedule: tool('Create a project or global scheduled runner job (scope defaults to global)', {
    ...optional(jobFields), title: text, instructions: text,
  }, { admin: true, routes: ['post /api/jobs'] }, (input, api) =>
    api('POST', '/api/jobs', { ...input, scope: input.scope ?? 'global', project_id: input.project_id ?? null })),
  update_schedule: tool('Update the supplied fields of a scheduled job', { id, ...optional(jobFields) }, { admin: true, routes: ['put /api/jobs/{id}'] },
    async ({ id, ...fields }, api) => {
      const current = find((await state(api)).jobs, id, 'Schedule');
      return api('PUT', `/api/jobs/${id}`, { ...pick(current, Object.keys(jobFields)), ...fields });
    }),
  set_schedule_enabled: tool('Enable or disable a scheduled job', { id, enabled: z.boolean() }, { admin: true, routes: ['patch /api/jobs/{id}/enabled'] },
    ({ id, enabled }, api) => api('PATCH', `/api/jobs/${id}/enabled`, { enabled })),
  run_schedule: tool('Start a scheduled job now', { id }, { admin: true, routes: ['post /api/jobs/{id}/run'] },
    ({ id }, api) => api('POST', `/api/jobs/${id}/run`)),

  // Profile, settings, providers and tool registration
  get_profile: tool('Read the user profile', {}, { routes: ['get /api/state'] }, async (_, api) => (await state(api)).profile),
  update_profile: tool('Update the user name and picture', { name: text, avatar: text.optional() }, { routes: ['put /api/profile'] },
    (input, api) => api('PUT', '/api/profile', input)),
  get_settings: tool('Read the manager settings', {}, { routes: ['get /api/state'] }, async (_, api) => pick((await state(api)).settings, settingKeys)),
  update_settings: tool('Update the supplied manager settings', optional(Object.fromEntries(settingKeys.map(key => [key, z.unknown()]))), { admin: true, routes: ['put /api/settings'] },
    (input, api) => api('PUT', '/api/settings', input)),
  reset_role_instructions: tool('Reset global role instructions, or remove a project override', { key: roleKey, project_id: z.int().nonnegative().optional() }, { admin: true, routes: ['post /api/roles/{role}/{project}/reset'] },
    ({ key, project_id }, api) => api('POST', `/api/roles/${key}/${project_id ?? 0}/reset`)),
  get_provider_health: tool('Availability, sign-in state, models and pauses of the providers', {}, { routes: ['get /api/providers'] }, (_, api) => providerHealth(api)),
  resume_provider: tool('Lift the quota pause of a provider model', { provider: z.enum(['codex', 'claude', 'ollama']), model: text.optional() }, { admin: true, routes: ['post /api/providers/{provider}/resume'] },
    ({ provider, model }, api) => api('POST', `/api/providers/${provider}/resume`, { model: model ?? '' })),
  get_mcp_status: tool('Whether the application MCP is registered for the agents DarkFab starts', {}, { routes: ['get /api/mcp/status'] }, async (_, api) => {
    const { docker, internal } = await api('GET', '/api/mcp/status');
    return { docker, internal: Object.fromEntries(Object.entries<any>(internal).map(([name, s]) => [name, { configured: s.configured }])) };
  }),
  setup_mcp: tool('Register the application MCP with a CLI on the host', { provider: z.enum(['codex', 'claude']) }, { admin: true, routes: ['post /api/mcp/setup'] },
    async (input, api) => pick(await api('POST', '/api/mcp/setup', input), ['provider', 'target', 'configured'])),
};

// Agent and role tools call the profile service directly, which the REST routes use as well.
const adminProfileTools: Record<string, string[]> = {
  create_agent: ['post /api/agents'], update_agent: ['put /api/agents/{id}'], delete_agent: ['delete /api/agents/{id}'],
  create_role: ['post /api/roles/catalog'], update_role: ['put /api/roles/catalog/{role}', 'put /api/roles/{role}/{project}'],
  delete_role: ['delete /api/roles/catalog/{role}'],
};

export const mcpTools = new Map<string, McpTool>([
  ...Object.entries(managementTools),
  ...[...profileTools].map(([name, { description, inputSchema, call }]): [string, McpTool] => [name, {
    description, inputSchema, call,
    admin: name in adminProfileTools,
    routes: adminProfileTools[name] ?? ['get /api/state'],
  }]),
]);
