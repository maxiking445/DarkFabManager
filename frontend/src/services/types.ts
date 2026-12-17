// Types of the API contract (contract/openapi.yaml). Never edit shapes here; change the contract.
import type { components } from '@darkfab/contract/schema';

type Schemas = components['schemas'];

export type State = Schemas['State'];
export type Onboarding = Schemas['Onboarding'];
export type UserProfile = Schemas['UserProfile'];
export type Assignee = Schemas['Assignee'];
export type AssigneeInput = Schemas['AssigneeInput'];
export type Project = Schemas['Project'];
export type ProjectDefinition = Schemas['ProjectDefinition'];
export type Ticket = Schemas['Ticket'];
export type TicketDetail = Schemas['TicketDetail'];
export type TicketLink = Schemas['TicketLink'];
export type TicketStatus = Schemas['TicketStatus'];
export type TicketType = Schemas['TicketType'];
export type CheckConfig = Schemas['CheckConfig'];
export type ModelChoice = Schemas['ModelChoice'];
export type Comment = Schemas['Comment'];
export type Check = Schemas['Check'];
export type InstructionSnapshot = Schemas['InstructionSnapshot'];
export type Run = Schemas['Run'];
export type RunSummary = Schemas['RunSummary'];
export type RunEvent = Schemas['RunEvent'];
export type LiveEvent = Schemas['LiveEvent'];
export type AgentProfile = Schemas['AgentProfile'];
export type AgentPermissions = Schemas['AgentPermissions'];
export type RoleCatalogEntry = Schemas['RoleCatalogEntry'];
export type RolePrompt = Schemas['RolePrompt'];
export type ScheduledJob = Schemas['ScheduledJob'];
export type Settings = Schemas['Settings'];
export type Providers = Schemas['Providers'];
export type LoginStatus = Schemas['LoginStatus'];
export type McpSetupResult = Schemas['McpSetupResult'];
export type GithubRepo = Schemas['GithubRepo'];
export type Inspection = Schemas['Inspection'];
export type PublishPreview = Schemas['PublishPreview'];
export type PublishInput = Schemas['PublishInput'];

/** A ticket being created or edited. Existing tickets are copied from `TicketDetail`; new ones have `id: 0`. */
export type TicketDraft = Omit<Schemas['TicketBase'], 'id' | 'assignee' | 'needs_attention' | 'assignment_locked'> & { id: number; check_config?: CheckConfig };

/** A project being created (`id: 0`) or edited. */
export type ProjectDraft = Project;

/** An agent being created (no id) or edited. */
export type AgentDraft = Omit<AgentProfile, 'id' | 'role'> & { id?: number; role?: string };

/** A scheduled job being created (no id) or edited. */
export type JobDraft = Omit<ScheduledJob, 'id'> & { id?: number };

/** Role editor state: editing an existing role prompt, or creating a new role. */
export type RoleDraft = {
  newRole?: boolean;
  role: string;
  name?: string;
  icon?: string;
  scope: number;
  instructions: string;
};
export type QueueEntry = Schemas['QueueEntry'];
export type McpStatus = Schemas['McpStatus'];
