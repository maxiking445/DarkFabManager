import type { RoleIconName } from '@darkfab/contract/role-icons';
import createClient from 'openapi-fetch';
import type { components, paths } from '@darkfab/contract/schema';

const client = createClient<paths>({ baseUrl: '' });

type Result<T> = { data?: T; error?: unknown; response: Response };

/** Returns the response body, or throws `Error(message)` for any non-2xx answer. */
async function unwrap<T>(request: Promise<Result<T>>): Promise<T> {
  const { data, error, response } = await request;
  if (!response.ok) {
    const message = typeof error === 'object' && error !== null ? (error as { error?: string }).error : undefined;
    throw Error(message || `HTTP ${response.status}`);
  }
  return data as T;
}

type Schemas = components['schemas'];
type Body<K extends keyof Schemas> = Schemas[K];

/**
 * One function per contract operation. Request and response types come from the OpenAPI
 * document, so a change of the contract surfaces here as a compile error.
 */
export const api = {
  // system
  state: () => unwrap(client.GET('/api/state')),
  saveProfile: (body: Body<'UserProfileInput'>) => unwrap(client.PUT('/api/profile', { body })),
  saveOnboarding: (body: Body<'OnboardingPatch'>) => unwrap(client.PUT('/api/onboarding', { body })),
  providers: () => unwrap(client.GET('/api/providers')),
  providerUsage: (provider: string, refresh = false) =>
    unwrap(client.GET('/api/providers/{provider}/usage', { params: { path: { provider }, query: refresh ? { refresh } : {} } })),

  // projects
  createProject: (body: Body<'ProjectInput'>) => unwrap(client.POST('/api/projects', { body })),
  updateProject: (id: number, body: Body<'ProjectInput'>) => unwrap(client.PUT('/api/projects/{id}', { params: { path: { id } }, body })),
  initializeProject: (id: number) => unwrap(client.POST('/api/projects/{id}/initialize', { params: { path: { id } } })),
  analyzeProject: (id: number) => unwrap(client.POST('/api/projects/{id}/analyze', { params: { path: { id } } })),
  importIssues: (id: number) => unwrap(client.POST('/api/projects/{id}/import-issues', { params: { path: { id } } })),
  inspectPath: (path: string) => unwrap(client.GET('/api/inspect', { params: { query: { path } } })),
  githubRepos: () => unwrap(client.GET('/api/github/repos')),

  // tickets
  ticket: (id: number) => unwrap(client.GET('/api/tickets/{id}', { params: { path: { id } } })),
  setAssignee: (id: number, body: Body<'AssigneeInput'>) =>
    unwrap(client.PUT('/api/tickets/{id}/assignee', { params: { path: { id } }, body })),
  createTicket: (body: Body<'TicketInput'>) => unwrap(client.POST('/api/tickets', { body })),
  updateTicket: (id: number, body: Body<'TicketInput'>) => unwrap(client.PUT('/api/tickets/{id}', { params: { path: { id } }, body })),
  deleteTicket: (id: number) => unwrap(client.DELETE('/api/tickets/{id}', { params: { path: { id } } })),
  moveTicket: (id: number, status: Body<'TicketStatus'>, comment: string) =>
    unwrap(client.POST('/api/tickets/{id}/move', { params: { path: { id } }, body: { status, comment } })),
  moveTickets: (projectId: number, ids: number[], status: string, comment: string) =>
    unwrap(client.POST('/api/projects/{id}/tickets/move', { params: { path: { id: projectId } }, body: { ids, status, comment } })),
  approveTicket: (id: number) => unwrap(client.POST('/api/tickets/{id}/approve', { params: { path: { id } } })),
  moveTicketToTop: (id: number) => unwrap(client.POST('/api/tickets/{id}/move-to-top', { params: { path: { id } } })),
  resumeTicket: (id: number) => unwrap(client.POST('/api/tickets/{id}/resume', { params: { path: { id } } })),
  pauseTicket: (id: number) => unwrap(client.POST('/api/tickets/{id}/pause', { params: { path: { id } } })),
  addComment: (id: number, body: string) => unwrap(client.POST('/api/tickets/{id}/comments', { params: { path: { id } }, body: { body } })),
  setDependencies: (id: number, ids: number[]) => unwrap(client.PUT('/api/tickets/{id}/dependencies', { params: { path: { id } }, body: { ids } })),
  searchTickets: (q: string, currentProjectId: number, projectId?: number) =>
    unwrap(client.GET('/api/tickets/search', { params: { query: { q, current_project_id: currentProjectId, ...(projectId ? { project_id: projectId } : {}) } } })),
  linkTicket: (id: number, ticketId: number) =>
    unwrap(client.POST('/api/tickets/{id}/links', { params: { path: { id } }, body: { ticket_id: ticketId } })),
  unlinkTicket: (id: number, otherId: number) =>
    unwrap(client.DELETE('/api/tickets/{id}/links/{otherId}', { params: { path: { id, otherId } } })),
  previewInstructions: (id: number, role: string) =>
    unwrap(client.GET('/api/tickets/{id}/instructions/{role}', { params: { path: { id, role } } })),

  // attachments
  uploadImage: (file: File) => unwrap(client.POST('/api/attachments', {
    body: file as unknown as string, bodySerializer: () => file, headers: { 'Content-Type': file.type }
  })),

  // runs and jobs
  runs: (query: { source?: 'scheduler' | 'manual' | 'workflow'; role?: string; limit?: number }) =>
    unwrap(client.GET('/api/runs', { params: { query } })),
  run: (id: number) => unwrap(client.GET('/api/runs/{id}', { params: { path: { id } } })),
  runEvents: (id: number) => unwrap(client.GET('/api/runs/{id}/events', { params: { path: { id } } })),
  cancelRun: (id: number) => unwrap(client.POST('/api/runs/{id}/cancel', { params: { path: { id } } })),
  createJob: (body: Body<'JobInput'>) => unwrap(client.POST('/api/jobs', { body })),
  updateJob: (id: number, body: Body<'JobInput'>) => unwrap(client.PUT('/api/jobs/{id}', { params: { path: { id } }, body })),
  resumeModel: (provider: string, model: string) => unwrap(client.POST('/api/providers/{provider}/resume', { params: { path: { provider } }, body: { model } })),
  setProviderEnabled: (provider: 'codex' | 'claude' | 'ollama', enabled: boolean) => unwrap(client.PUT('/api/providers/{provider}/enabled', { params: { path: { provider } }, body: { enabled } })),
  resumeAllWorkers: () => unwrap(client.POST('/api/workers/resume')),
  queue: () => unwrap(client.GET('/api/queue')),
  reorderQueue: (status: 'ready_check' | 'todo' | 'test', body: Body<'QueueOrderInput'>) =>
    unwrap(client.PUT('/api/queue/{status}', { params: { path: { status } }, body })),
  setJobEnabled: (id: number, enabled: boolean) => unwrap(client.PATCH('/api/jobs/{id}/enabled', { params: { path: { id } }, body: { enabled } })),
  runJob: (id: number) => unwrap(client.POST('/api/jobs/{id}/run', { params: { path: { id } } })),

  // agents, roles, settings
  createAgent: (body: Body<'AgentInput'>) => unwrap(client.POST('/api/agents', { body })),
  updateAgent: (id: number, body: Body<'AgentInput'>) => unwrap(client.PUT('/api/agents/{id}', { params: { path: { id } }, body })),
  deleteAgent: (id: number) => unwrap(client.DELETE('/api/agents/{id}', { params: { path: { id } } })),
  deleteRole: (role: string) => unwrap(client.DELETE('/api/roles/catalog/{role}', { params: { path: { role } } })),
  createRole: (body: { key: string; name: string; icon?: RoleIconName; instructions?: string }) => unwrap(client.POST('/api/roles/catalog', { body })),
  updateRole: (role: string, body: { icon?: RoleIconName; instructions?: string; project_id?: number }) =>
    unwrap(client.PUT('/api/roles/catalog/{role}', { params: { path: { role } }, body })),
  saveRolePrompt: (role: string, project: number, instructions: string) =>
    unwrap(client.PUT('/api/roles/{role}/{project}', { params: { path: { role, project } }, body: { instructions } })),
  resetRolePrompt: (role: string, project: number) =>
    unwrap(client.POST('/api/roles/{role}/{project}/reset', { params: { path: { role, project } } })),
  saveSettings: (body: Body<'SettingsPatch'>) => unwrap(client.PUT('/api/settings', { body })),

  // integrations
  startLogin: (provider: string) => unwrap(client.POST('/api/login/{session}', { params: { path: { session: provider } } })),
  tools: () => unwrap(client.GET('/api/tools')),
  setToolEnabled: (tool: string, enabled: boolean) => unwrap(client.PUT('/api/tools/{tool}', { params: { path: { tool } }, body: { enabled } })),
  setToolLink: (tool: string, provider: 'codex' | 'claude', enabled: boolean) =>
    unwrap(client.PUT('/api/tools/{tool}/providers/{provider}', { params: { path: { tool, provider } }, body: { enabled } })),
  applyTool: (tool: string) => unwrap(client.POST('/api/tools/{tool}/apply', { params: { path: { tool } } })),
  submitLoginCode: (id: string, code: string) => unwrap(client.POST('/api/login/{session}/code', { params: { path: { session: id } }, body: { code } })),
  cancelLogin: (id: string) => unwrap(client.POST('/api/login/{session}/cancel', { params: { path: { session: id } } })),
  loginStatus: (id: string) => unwrap(client.GET('/api/login/{session}', { params: { path: { session: id } } }))
};
