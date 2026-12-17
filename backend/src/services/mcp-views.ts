// What MCP responses may contain of profiles and configuration. These are allowlists: the stored objects are free-form,
// and no filter recognises every secret in them. Anything not listed here is never returned.
import { z } from 'zod';
import { workflowRoles } from '../schemas.ts';

type View = Record<string, z.ZodType>;

const text = z.string();
const flag = z.boolean();
const modelChoice = z.object({ provider: text.optional(), model: text.optional() });

// Tool patterns such as `Bash(...)` can embed anything, so only plain built-in tool names are shown.
const toolNames = ['Read', 'Write', 'Edit', 'MultiEdit', 'Glob', 'Grep', 'LS', 'Bash', 'WebFetch', 'WebSearch', 'NotebookEdit', 'TodoWrite', 'Task'];

const permissionFields: View = {
  codexApproval: z.enum(['', 'never', 'on-request', 'auto-review']),
  claudeMode: z.enum(['', 'manual', 'acceptEdits', 'auto']),
  claudeAllowedTools: text.refine(value => value.split(',').every(name => !name.trim() || toolNames.includes(name.trim()))),
};

// Free-text settings such as commands, URLs and descriptions are raw configuration: they are written, never read back.
const modelView = z.object({ provider: z.enum(['', 'codex', 'claude', 'ollama']).optional().catch(undefined), model: text.optional() });

// Keys of stored records are free-form too: only the known roles and providers are shown.
const perKey = (keys: readonly string[], value: z.ZodType): View => Object.fromEntries(keys.map(key => [key, value]));

const definitionFields: View = {
  workerLimit: z.int(),
  mergeMethod: z.enum(['squash', 'merge']),
  mergeAfterReview: flag,
  codeReview: flag,
  roleModels: z.object(Object.fromEntries(workflowRoles.map(role => [role, modelView.optional()]))),
};

// Names a response may mention as being set, without their values.
const definitionSettings = ['purpose', 'audience', 'behavior', 'scope', 'boundaries', 'languages', 'frameworks', 'runtime',
  'packageManager', 'database', 'architecture', 'conventions', 'installCommand', 'startCommand', 'buildCommand',
  'testCommand', 'testEnvironment', 'qualityRules', 'requiredChecks', 'notes'];
const checkSettings = ['testCommand', 'http'];

/** The listed fields of a stored object. A value of an unexpected shape is left out as well. */
function allowed(fields: View) {
  return (source: unknown): Record<string, unknown> => Object.fromEntries(Object.entries(Object(source)).flatMap(([key, value]) => {
    const parsed = Object.hasOwn(fields, key) ? fields[key].safeParse(value) : undefined;
    return parsed?.success ? [[key, parsed.data]] : [];
  }));
}

const configured = (names: string[], source: unknown) => names.filter(name => {
  const value = (Object(source) as Record<string, unknown>)[name];
  return Array.isArray(value) ? value.length > 0 : !!value;
});

export const safePermissions = allowed(permissionFields);
export const safeDefinition = allowed(definitionFields);
export const configuredSettings = (definition: unknown) => configured(definitionSettings, definition);
export const configuredChecks = (checkConfig: unknown) => configured(checkSettings, checkConfig);

export const safeRoleModels = allowed(perKey(workflowRoles, modelView));
export const safeAssignments = allowed(perKey(workflowRoles, z.int()));
export const safeRoleLimits = allowed(perKey(workflowRoles, z.int().nonnegative()));
export const safeProviderLimits = allowed(perKey(['codex', 'claude', 'ollama'], z.int().nonnegative()));
/** An agent profile without instructions, capabilities and unknown permission entries. */
export function safeAgent(agent: Record<string, any>) {
  const { id, name, roles, provider, model, avatar, enabled, thinking_level } = agent;
  return { id, name, roles, provider, model, avatar, enabled, thinking_level, permissions: safePermissions(agent.permissions) };
}

const pick = (source: Record<string, any>, keys: string[]) => Object.fromEntries(keys.filter(key => key in source).map(key => [key, source[key]]));
const safeOutcome = (outcome: unknown) => (['pass', 'fail', 'blocked'].includes(outcome as string) ? outcome as string : null);

// Snapshots, results, check evidence and log text are raw CLI output and are never returned.
export const safeRun = (run: Record<string, any>) => ({
  ...pick(run, ['id', 'ticket_id', 'job_id', 'role', 'provider', 'model', 'status', 'started_at', 'ended_at',
    'job_title', 'trigger_source', 'requested_at']),
  ...(safeOutcome(run.result?.outcome) ? { outcome: safeOutcome(run.result.outcome) } : {}),
});

/** A catalog tool without its link messages, which quote CLI output. */
export const safeTool = (tool: Record<string, any>) => ({
  ...pick(tool, ['id', 'name', 'builtIn', 'installed', 'enabled']),
  providers: (tool.providers as Record<string, any>[]).map(link => pick(link, ['provider', 'supported', 'enabled', 'state', 'profiles'])),
});

export const safeUsage = (usage: Record<string, any>) => ({
  ...pick(usage, ['provider', 'status', 'updatedAt', 'stale']),
  windows: (usage.windows as Record<string, any>[]).map(window => pick(window, ['period', 'scope', 'usedPercent', 'remainingPercent', 'resetsAt'])),
});

/** A scheduled job without its instructions. */
export const safeJob = (job: Record<string, any>) => ({
  ...pick(job, ['id', 'project_id', 'agent_id', 'scope', 'title', 'utc_time', 'cron', 'timezone', 'enabled', 'next_run', 'queued']),
  has_instructions: !!job.instructions,
  last_run: job.last_run && { ...pick(job.last_run, ['id', 'status', 'started_at']), outcome: safeOutcome(job.last_run.outcome) },
});

/** A role without its instructions, in any scope. */
export const safeRole = (role: Record<string, any>) => ({
  ...pick(role, ['key', 'name', 'icon']),
  has_instructions: !!role.instructions,
  ...(role.project_overrides ? { project_overrides: role.project_overrides.map((entry: Record<string, any>) => ({ project_id: entry.project_id, has_instructions: !!entry.instructions })) } : {}),
});

export const safeProject = (project: Record<string, any>) => ({
  ...pick(project, ['id', 'name', 'repo_path', 'github_repo', 'target_branch', 'created_at', 'updated_at']),
  definition: safeDefinition(project.definition), configured_settings: configuredSettings(project.definition),
});

const ticketSettings = ['instructions', 'test_instructions', 'required_capabilities'];
/** Ticket content and state. Instructions, capabilities and check settings are only named. */
export const safeTicketFields = (ticket: Record<string, any>) => ({
  ...pick(ticket, ['id', 'project_id', 'type', 'ticket_type', 'title', 'description', 'acceptance', 'desired_behavior', 'unacceptable_behavior',
    'status', 'flag', 'revision', 'approved_revision', 'approved_at', 'retry_at', 'retry_count', 'repair_count', 'branch', 'pr_url',
    'created_at', 'updated_at', 'assignee', 'needs_attention', 'assignment_locked', 'can_move_to_top', 'review_agents']),
  agent_assignments: safeAssignments(ticket.agent_assignments),
  configured_settings: ticketSettings.filter(name => {
    const value = ticket[name];
    return typeof value === 'string' ? !!value : Object.keys(Object(value)).length > 0;
  }),
  configured_checks: configuredChecks(ticket.check_config),
});

export const safeComment = (comment: Record<string, any>) =>
  pick(comment, ['id', 'ticket_id', 'author', 'author_kind', 'author_display', 'body', 'attachment', 'created_at']);

/**
 * A caller cannot send back what it was not shown. When it replaces a stored object, the hidden entries are kept,
 * so that reading and writing an object does not destroy them.
 */
export function keepHidden(view: (source: unknown) => Record<string, unknown>, current: unknown, supplied: unknown) {
  const shown = view(current);
  const hidden = Object.entries(Object(current)).filter(([key]) => !Object.hasOwn(shown, key));
  return { ...Object.fromEntries(hidden), ...Object(supplied) };
}

// Waiting reasons the manager writes itself. Any other reason may quote command output, errors or agent text.
const fixedReasons = new Set([
  'Answer questions and run Ready Check again', 'Answer questions, then resume the ticket', 'Decision required',
  'Implementation could not complete', 'No implementation changes to commit', 'Requirements changed; approve again',
  'Requirements changed during work', 'Waiting for review agents', 'Waiting for code review', 'Waiting for the next reviewer',
  'Waiting for GitHub checks', 'Waiting for dependencies', 'Paused by user', 'Merging the pull request',
  'Resolve the target branch merge conflict', 'Pull request was closed outside the manager', 'Merge awaits GitHub requirements',
  'Required GitHub checks failed or are missing.',
]);

export const safeWaitReason = (flagName: string, reason: string) => {
  if (!reason || fixedReasons.has(reason)) return reason;
  // The names of the missing capabilities are configuration.
  return flagName === 'capability' ? 'Assign an agent with the required capabilities' : 'Technical failure; see the manager UI';
};

/** A pause reason quotes the provider error, so only the fact of the pause is kept. */
export const safeQueue = <E extends { reason: string }>(entries: E[]) =>
  entries.map(entry => ({ ...entry, reason: entry.reason.replace(/( is paused):[\s\S]*$/, '$1') }));

const OMITTED = '[check output omitted]';

/**
 * Removes command output from comments the manager or an agent wrote: every line that also appears in a command or
 * HTTP check report of the ticket, and the error quoted by a manager escalation. Human comments are kept.
 */
export function safeComments<C extends { author: string; author_kind?: string; body: string }>(comments: C[], checks: Record<string, any>[]): C[] {
  const reported = new Set(checks.filter(check => check.kind === 'command' || check.kind === 'http')
    .flatMap(check => String(check.evidence).split('\n').map(line => line.trim())).filter(Boolean));
  return comments.map(comment => {
    if (comment.author === 'User' || comment.author_kind === 'human') return comment;
    if (comment.author === 'Manager' && comment.body.startsWith('Human clarification needed:')) {
      return { ...comment, body: 'Human clarification needed: see the manager UI' };
    }
    const lines = comment.body.split('\n').map(line => reported.has(line.trim()) ? OMITTED : line);
    return { ...comment, body: lines.filter((line, i) => line !== OMITTED || lines[i - 1] !== OMITTED).join('\n') };
  });
}
