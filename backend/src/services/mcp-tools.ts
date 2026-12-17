// MCP tools for the management operations of the app. Every tool calls the service the HTTP route calls,
// so validation and workflow guards exist in one place only. See docs/mcp.md.
import { z } from 'zod';
import { profileTools } from '../profile-tools.ts';
import { ProfileError, profileId, resetRoleInstructions, roleKey } from '../profiles.ts';
import { settingsSchema, workflowRoles } from '../schemas.ts';
import * as integrations from './integrations.ts';
import * as jobs from './jobs.ts';
import {
  configuredSettings, keepHidden, safeAssignments, safeComment, safeComments, safeDefinition, safeJob, safePermissions, safeProject,
  safeProviderLimits, safeQueue, safeRoleLimits, safeRoleModels, safeRun, safeTicketFields, safeTool, safeUsage, safeWaitReason,
} from './mcp-views.ts';
import * as projects from './projects.ts';
import * as runs from './runs.ts';
import * as system from './system.ts';
import * as tickets from './tickets.ts';
import * as toolCatalog from './tools.ts';
import type { Caller } from './mcp-server.ts';

/** Some items of a batch failed: reported with `isError` and the whole per-item report. */
export class PartialFailure extends Error {
  constructor(message: string, readonly report: object) { super(message); }
}

export type McpTool = {
  description: string;
  inputSchema: unknown;
  /** Admin tools need the admin bearer token. */
  admin: boolean;
  /** HTTP operations (contract notation) this tool stands for. */
  routes: string[];
  call: (input: unknown, caller: Caller) => unknown;
};

export class InvalidArguments extends Error {}

type Options = { admin?: boolean; routes: string[] };

function tool<S extends z.ZodRawShape>(description: string, shape: S, options: Options,
  execute: (input: z.output<z.ZodObject<S>>, caller: Caller) => unknown): McpTool {
  const schema = z.strictObject(shape);
  return {
    description,
    inputSchema: z.toJSONSchema(schema, { io: 'input' }),
    admin: !!options.admin,
    routes: options.routes,
    call(input, caller) {
      const parsed = schema.safeParse(input);
      if (!parsed.success) {
        throw new InvalidArguments(parsed.error.issues.map(i => [i.path.join('.'), i.message].filter(Boolean).join(': ')).join('; '));
      }
      return execute(parsed.data as z.output<z.ZodObject<S>>, caller);
    },
  };
}

const id = profileId;
const text = z.string();
const record = z.record(z.string(), z.unknown());
const confirm = z.literal(true).describe('Must be true: confirms an operation that cannot be undone.');

// Field types only. Required fields and value rules are enforced by the services.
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

// Responses are built field by field (see mcp-views.ts). Stored rows and CLI results are never passed through.
const safeCheck = (check: Record<string, any>) => pick(check, ['id', 'run_id', 'kind', 'status', 'created_at']);
// Check settings are write-only: only the names of those that are set are returned.
const hiddenCheckConfig = () => ({});
function safeTicket(ticket: ReturnType<typeof tickets.getTicket> & Record<string, any>) {
  return {
    ...safeTicketFields(ticket), role_models: safeRoleModels(ticket.role_models),
    wait_reason: safeWaitReason(ticket.flag, ticket.wait_reason), dependencies: ticket.dependencies, links: ticket.links,
    comments: safeComments(ticket.comments as any[], ticket.checks).map(safeComment), assignment_activity: ticket.assignment_activity,
    runs: ticket.runs.map(safeRun), checks: ticket.checks.map(safeCheck),
  };
}

function safeSettings() {
  const shown: Record<string, any> = pick(system.getSettings(), Object.keys(settingsSchema.shape));
  if (shown.agentPermissions) shown.agentPermissions = safePermissions(shown.agentPermissions);
  if (shown.limits) shown.limits = safeRoleLimits(shown.limits);
  if (shown.providerLimits) shown.providerLimits = safeProviderLimits(shown.providerLimits);
  for (const key of Object.keys(shown).filter(key => key.startsWith('role:'))) shown[key] = pick(Object(shown[key]), ['provider', 'model']);
  return shown;
}

/** What a role would be given, without the instruction texts themselves. */
function safeInstructions(snapshot: ReturnType<typeof tickets.ticketInstructions>) {
  const { agent, role, dependencies } = snapshot;
  const current = tickets.getTicket(snapshot.ticket.id);
  return {
    role, project: safeProject(snapshot.project),
    agent: agent && { ...pick(agent, ['id', 'name', 'avatar', 'thinkingLevel']), permissions: safePermissions(agent.permissions) },
    has_global_instructions: !!snapshot.global, has_project_instructions: !!snapshot.local,
    ticket: safeTicketFields(snapshot.ticket), dependencies,
    comments: safeComments(current.comments as any[], current.checks).slice(-20).map(safeComment),
  };
}

/** Partial updates of objects that responses show only in part. */
function updateProject(id: number, fields: Record<string, any>) {
  if (fields.definition) fields.definition = keepHidden(safeDefinition, projects.getProject(id).definition, fields.definition);
  return projects.patchProject(id, fields);
}
function updateTicket(id: number, fields: Record<string, any>) {
  if (fields.check_config || fields.role_models || fields.agent_assignments) {
    const current = tickets.getTicket(id);
    if (fields.check_config) fields.check_config = keepHidden(hiddenCheckConfig, current.check_config, fields.check_config);
    if (fields.role_models) fields.role_models = keepHidden(safeRoleModels, current.role_models, fields.role_models);
    if (fields.agent_assignments) fields.agent_assignments = keepHidden(safeAssignments, current.agent_assignments, fields.agent_assignments);
  }
  return tickets.patchTicket(id, fields);
}
function updateSettings(input: Record<string, any>) {
  const current: Record<string, any> = system.getSettings();
  const views = { agentPermissions: safePermissions, limits: safeRoleLimits, providerLimits: safeProviderLimits };
  for (const [key, view] of Object.entries(views)) {
    if (input[key]) input[key] = keepHidden(view, current[key], input[key]);
  }
  return system.updateSettings(input);
}

/** Health without CLI output or error text, which may quote account details. */
async function providerHealth() {
  return Object.entries<any>(await system.providers()).map(([provider, status]) => ({
    provider, available: status.available, authenticated: status.authenticated, models: status.models,
    paused: (status.paused || []).map(({ model, until, attempts }: any) => ({ model, until, attempts })),
  }));
}

const ticketAction = (description: string, action: string, admin: boolean, execute: (id: number) => unknown) =>
  tool(description, { id }, { admin, routes: [`post /api/tickets/{id}/${action}`] }, ({ id }) => execute(id));

const managementTools: Record<string, McpTool> = {
  get_health: tool('Check that the manager answers', {}, { routes: ['get /api/health'] }, () => system.health()),

  // Projects and repositories
  list_projects: tool('List DarkFab projects', {}, { routes: ['get /api/state'] }, () =>
    system.state().projects.map(p => pick(p, ['id', 'name', 'repo_path', 'github_repo', 'target_branch']))),
  get_project: tool('Read one project including its definition', { id }, { routes: ['get /api/state'] }, ({ id }) => safeProject(projects.getProject(id))),
  create_project: tool('Register a project from a local repository path or a GitHub repository', { ...optional(projectFields), name: text }, { admin: true, routes: ['post /api/projects'] },
    input => projects.createProject(input)),
  update_project: tool('Update the supplied project fields. A supplied definition replaces the whole definition.', { id, ...optional(projectFields) }, { admin: true, routes: ['put /api/projects/{id}'] },
    ({ id, ...fields }) => updateProject(id, fields)),
  inspect_repository: tool('Detect the toolchain of a local repository path', { path: text }, { admin: true, routes: ['get /api/inspect'] },
    ({ path }) => projects.inspectPath(path)),
  list_project_build_files: tool('Names of the build files found in a project repository (contents are not returned)', { id }, { routes: ['get /api/projects/{id}/inspect'] },
    ({ id }) => ({ files: Object.keys(projects.buildFiles(id)) })),
  initialize_project: tool('Create the .darkfab folder and import its tickets', { id }, { admin: true, routes: ['post /api/projects/{id}/initialize'] },
    ({ id }) => projects.initializeProject(id)),
  analyze_project: tool('Analyze the repository and create provisional draft tickets', { id }, { admin: true, routes: ['post /api/projects/{id}/analyze'] },
    ({ id }) => {
      const { ok, modules, created, definition } = projects.analyzeProject(id);
      return { ok, modules, created, definition: safeDefinition(definition), configured_settings: configuredSettings(definition) };
    }),
  list_project_issues: tool('List number, title, URL and labels of the open GitHub issues of a project', { id }, { routes: ['get /api/projects/{id}/issues'] },
    async ({ id }) => (await projects.listIssues(id) as Record<string, any>[]).map(issue =>
      ({ ...pick(issue, ['number', 'title', 'url']), labels: (issue.labels || []).map((label: any) => label.name) }))),
  import_project_issues: tool('Import open GitHub issues as draft tickets', { id }, { admin: true, routes: ['post /api/projects/{id}/import-issues'] },
    ({ id }) => projects.importIssues(id)),
  list_github_repositories: tool('List GitHub repositories visible to the manager', {}, { admin: true, routes: ['get /api/github/repos'] },
    async () => (await integrations.githubRepositories()).map((repo: any) => pick(repo, ['nameWithOwner', 'isPrivate', 'localPath']))),
  clone_github_repository: tool('Clone a GitHub repository (owner/name) into the managed folder', { repo: text }, { admin: true, routes: ['post /api/github/clone'] },
    ({ repo }) => integrations.cloneRepository(repo)),

  // Tickets
  list_tickets: tool('List tickets, optionally by project', { project_id: id.optional() }, { routes: ['get /api/state'] }, ({ project_id }) =>
    system.state().tickets.filter(t => !project_id || t.project_id === project_id)
      .map(t => pick(t, ['id', 'project_id', 'title', 'status', 'flag']))),
  search_tickets: tool('Search tickets across projects by ID, title or project name', { query: text, project_id: id.optional(), current_project_id: id.optional() }, { routes: ['get /api/tickets/search'] },
    ({ query, project_id, current_project_id }) => tickets.searchTickets(query, project_id ?? 0, current_project_id ?? 0)),
  get_ticket: tool('Read a ticket with comments, dependencies, links, runs and checks', { id }, { routes: ['get /api/tickets/{id}'] },
    ({ id }) => safeTicket(tickets.getTicket(id))),
  get_ticket_instructions: tool('Preview what an agent role would be given for a ticket (instruction texts are not returned)', { id, role: z.enum(['clarify', 'implement', 'test', 'review']) }, { routes: ['get /api/tickets/{id}/instructions/{role}'] },
    ({ id, role }) => safeInstructions(tickets.ticketInstructions(id, role))),
  create_ticket: tool('Create a draft ticket for an existing project', {
    ...optional(ticketFields), project_id: id, title: text, desired_behavior: text, unacceptable_behavior: text,
  }, { routes: ['post /api/tickets'] }, input => ({ ...tickets.createTicket(input), status: 'draft' })),
  update_ticket: tool('Update the supplied ticket fields. Raises the revision; a ticket past Draft becomes stale until it is resumed.', { id, ...optional(ticketFields) }, { routes: ['put /api/tickets/{id}'] },
    ({ id, ...fields }) => updateTicket(id, fields)),
  delete_ticket: tool('Delete a ticket with its comments and history. Running tickets cannot be deleted.', { id, confirm }, { admin: true, routes: ['delete /api/tickets/{id}'] },
    ({ id }, { log }) => tickets.deleteTicket(id, log)),
  add_comment: tool('Add a comment to a ticket. With admin scope it counts as a human comment, otherwise it is labelled "MCP client".', { id, body: text }, { routes: ['post /api/tickets/{id}/comments'] },
    ({ id, body }, { scope }) => tickets.addComment(id, body, scope === 'admin' ? 'User' : 'MCP client')),
  answer_ticket: tool('Answer an open question: add the answer as a comment and resume the ticket', { id, body: text }, { admin: true, routes: ['post /api/tickets/{id}/comments', 'post /api/tickets/{id}/resume'] },
    ({ id, body }) => tickets.answerTicket(id, body)),
  set_ticket_assignee: tool('Assign a ticket to nobody, a human or an agent', {
    id, kind: z.enum(['unassigned', 'human', 'agent']), agent_id: id.optional(), role: text.optional(),
  }, { routes: ['put /api/tickets/{id}/assignee'] }, ({ id, ...assignee }) => tickets.setAssignee(id, assignee)),
  link_tickets: tool('Add an informational link between two tickets', { id, ticket_id: id }, { routes: ['post /api/tickets/{id}/links'] },
    ({ id, ticket_id }) => tickets.addLink(id, ticket_id)),
  unlink_tickets: tool('Remove the link between two tickets', { id, ticket_id: id }, { routes: ['delete /api/tickets/{id}/links/{otherId}'] },
    ({ id, ticket_id }) => tickets.removeLink(id, ticket_id)),
  set_ticket_dependencies: tool('Replace the dependencies of a ticket. Removing one can release waiting work.', { id, ids: z.array(id) }, { admin: true, routes: ['put /api/tickets/{id}/dependencies'] },
    ({ id, ids }) => tickets.setDependencies(id, ids)),
  move_ticket: tool('Move a ticket to another column under the manual move rules', { id, status: text, comment: text.optional() }, { admin: true, routes: ['post /api/tickets/{id}/move'] },
    ({ id, ...move }) => tickets.manualMove(id, move)),
  bulk_move_tickets: tool('Move several tickets of one project. Reports each ticket; any failure marks the result as an error.', {
    project_id: id, ids: z.array(id).nonempty(), status: text, comment: text.optional(),
  }, { admin: true, routes: ['post /api/projects/{id}/tickets/move'] }, ({ project_id, ...move }, { log }) => {
    const result = tickets.bulkMove(project_id, move, log);
    const report = { ...result, counts: { moved: result.moved.length, unchanged: result.unchanged.length, failed: result.failed.length } };
    if (result.failed.length) throw new PartialFailure('Some tickets could not be moved', report);
    return report;
  }),
  approve_ticket: ticketAction('Approve a draft ticket so it enters Ready Check', 'approve', true, tickets.approveTicket),
  move_ticket_to_top: ticketAction('Give a waiting ticket the highest priority in its queue', 'move-to-top', false, tickets.moveTicketToTop),
  resume_ticket: ticketAction('Resume a blocked or paused ticket', 'resume', true, tickets.resumeTicket),
  pause_ticket: ticketAction('Pause a ticket', 'pause', false, tickets.pauseTicket),

  // Queue and runs
  get_queue: tool('Read the waiting queues and their versions', {}, { routes: ['get /api/queue'] }, () => safeQueue(runs.getQueue())),
  reorder_queue: tool('Reorder one queue; version must match the queue that was read', { status: text, ids: z.array(id), version: text }, { routes: ['put /api/queue/{status}'] },
    ({ status, ...order }) => safeQueue(runs.reorder(status, order))),
  list_runs: tool('List the latest 100 runs, optionally for one ticket', { ticket_id: id.optional() }, { routes: ['get /api/state'] }, ({ ticket_id }) =>
    system.state().runs.filter((r: any) => !ticket_id || r.ticket_id === ticket_id).map(safeRun)),
  list_run_history: tool('Run history filtered by source and role', {
    source: z.enum(['scheduler', 'manual', 'workflow']).optional(), role: text.optional(), limit: z.int().positive().max(1_000_000).optional(),
  }, { routes: ['get /api/runs'] }, input => {
    const history = runs.listRuns(input);
    return { ...history, runs: history.runs.map(safeRun) };
  }),
  get_run: tool('Read the state of one run', { id }, { routes: ['get /api/runs/{id}'] }, ({ id }) => safeRun(runs.getRun(id))),
  get_run_events: tool('Read the event timeline of a run (kind and time; log text is not returned)', { id }, { admin: true, routes: ['get /api/runs/{id}/events'] },
    ({ id }) => runs.getRunEvents(id).map(event => pick(event, ['id', 'run_id', 'kind', 'created_at']))),
  cancel_run: tool('Cancel an active run', { id, confirm }, { admin: true, routes: ['post /api/runs/{id}/cancel'] },
    ({ id }) => runs.cancelRun(id)),

  // Scheduled jobs
  list_schedules: tool('List scheduled jobs with their last run (instructions are not returned)', {}, { routes: ['get /api/state'] }, () => jobs.listJobs().map(safeJob)),
  create_schedule: tool('Create a project or global scheduled runner job (scope defaults to global)', {
    ...optional(jobFields), title: text, instructions: text,
  }, { admin: true, routes: ['post /api/jobs'] }, input =>
    jobs.createJob({ ...input, scope: input.scope ?? 'global', project_id: input.project_id ?? null })),
  update_schedule: tool('Update the supplied fields of a scheduled job', { id, ...optional(jobFields) }, { admin: true, routes: ['put /api/jobs/{id}'] },
    ({ id, ...fields }) => jobs.patchJob(id, fields)),
  set_schedule_enabled: tool('Enable or disable a scheduled job', { id, enabled: z.boolean() }, { admin: true, routes: ['patch /api/jobs/{id}/enabled'] },
    ({ id, enabled }) => jobs.setJobEnabled(id, { enabled })),
  run_schedule: tool('Start a scheduled job now', { id }, { admin: true, routes: ['post /api/jobs/{id}/run'] },
    ({ id }) => jobs.runJob(id)),

  // Profile, settings, providers and catalog tools
  get_profile: tool('Read the user profile', {}, { routes: ['get /api/state'] }, () => system.getProfile()),
  update_profile: tool('Update the user name and picture', { name: text, avatar: text.optional() }, { routes: ['put /api/profile'] },
    input => system.updateProfile(input)),
  update_onboarding: tool('Update the progress of the first-launch setup guide', {
    status: text.optional(), step: text.optional(), skipped: z.array(text).optional(), project_id: z.int().nonnegative().optional(),
  }, { routes: ['put /api/onboarding'] }, input => system.updateOnboarding(input)),
  get_settings: tool('Read the manager settings', {}, { routes: ['get /api/state'] }, () => safeSettings()),
  update_settings: tool('Update the supplied manager settings', settingsSchema.shape, { admin: true, routes: ['put /api/settings'] },
    input => updateSettings(input)),
  reset_role_instructions: tool('Reset global role instructions, or remove a project override', { key: roleKey, project_id: z.int().nonnegative().optional(), confirm }, { admin: true, routes: ['post /api/roles/{role}/{project}/reset'] },
    ({ key, project_id }) => resetRoleInstructions(key, project_id ?? 0)),
  get_provider_health: tool('Availability, sign-in state, models and pauses of the providers', {}, { routes: ['get /api/providers'] }, () => providerHealth()),
  resume_provider: tool('Lift the quota pause of a provider model', { provider: z.enum(['codex', 'claude', 'ollama']), model: text.optional() }, { admin: true, routes: ['post /api/providers/{provider}/resume'] },
    ({ provider, model }) => system.resumeProvider(provider, model ?? '')),
  get_provider_usage: tool('Daily and weekly plan usage of a provider', { provider: z.enum(['codex', 'claude', 'ollama', 'github']), refresh: z.boolean().optional() }, { routes: ['get /api/providers/{provider}/usage'] },
    async ({ provider, refresh }) => safeUsage(await system.usage(provider, !!refresh))),
  list_tools: tool('The MCP tool catalog with the state of its provider links', {}, { routes: ['get /api/tools'] },
    async () => (await toolCatalog.list()).map(safeTool)),
  set_tool_enabled: tool('Switch a catalog tool on or off, for all providers or for one', { tool: text, provider: z.enum(['codex', 'claude']).optional(), enabled: z.boolean() },
    { admin: true, routes: ['put /api/tools/{tool}', 'put /api/tools/{tool}/providers/{provider}'] },
    async ({ tool, provider, enabled }) => safeTool(await (provider ? toolCatalog.setProviderEnabled(tool, provider, enabled) : toolCatalog.setEnabled(tool, enabled)))),
  apply_tool: tool('Apply the saved provider links of a catalog tool again', { tool: text }, { admin: true, routes: ['post /api/tools/{tool}/apply'] },
    async ({ tool }) => safeTool(await toolCatalog.apply(tool))),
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
    description, inputSchema,
    call(input: unknown) {
      try {
        return call(input);
      } catch (error) {
        if (error instanceof ProfileError && error.status === 400) throw new InvalidArguments(error.message);
        throw error;
      }
    },
    admin: name in adminProfileTools,
    routes: adminProfileTools[name] ?? ['get /api/state'],
  }]),
]);
