// Request validation. The shapes mirror contract/openapi.yaml.
import { z } from 'zod';
import { cronError } from '@darkfab/contract/cron';

export const projectSchema = z.object({
  name: z.string().trim().min(1),
  repo_path: z.string().optional(),
  github_repo: z.string().optional(),
  target_branch: z.string().optional(),
  definition: z.record(z.string(), z.unknown()).optional()
});

export const ticketSchema = z.object({
  project_id: z.number().int().positive().optional(),
  title: z.string().trim().min(1),
  description: z.string().optional(),
  acceptance: z.string().optional(),
  instructions: z.string().optional(),
  test_instructions: z.string().optional(),
  ticket_type: z.enum(['story', 'bugfix', 'feature']).optional(),
  desired_behavior: z.string().trim().min(1),
  unacceptable_behavior: z.string().trim().min(1),
  agent_assignments: z.record(z.string(), z.number().int().nonnegative()).optional(),
  review_agents: z.array(z.number().int().positive()).optional(),
  required_capabilities: z.record(z.string(), z.array(z.string().trim().min(1))).optional(),
  role_models: z.record(z.string(), z.unknown()).optional(),
  check_config: z.record(z.string(), z.unknown()).optional()
});

export const agentSchema = z.object({
  name: z.string().trim().min(1).max(80),
  role: z.string().trim().max(40).optional(),
  roles: z.array(z.string().trim().min(1).max(40)).default([]),
  provider: z.enum(['', 'codex', 'claude', 'ollama']),
  model: z.string().max(100).default(''),
  avatar: z.enum(['fox', 'owl', 'wolf', 'cat', 'bear', 'rabbit', 'otter', 'raven']).default('fox'),
  instructions: z.string().default(''),
  capabilities: z.string().default(''),
  permissions: z.record(z.string(), z.unknown()).optional(),
  enabled: z.union([z.boolean(), z.number()]).default(true),
  thinking_level: z.enum(['low', 'medium', 'high', 'xhigh']).default('medium')
});

export const jobSchema = z.object({
  project_id: z.number().int().positive().nullable().optional(),
  agent_id: z.number().int().positive().nullable().optional(),
  scope: z.enum(['project', 'global']).default('project'),
  title: z.string().trim().min(1),
  instructions: z.string().trim().min(1),
  utc_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  // A non-empty expression replaces the daily time.
  cron: z.string().trim().default(''),
  timezone: z.string().default('UTC').refine(value => {
    try { new Intl.DateTimeFormat('en-US', { timeZone: value }); return true; } catch { return false; }
  }),
  enabled: z.union([z.boolean(), z.number()]).optional()
}).superRefine((job, context) => {
  const reason = job.cron && cronError(job.cron);
  if (reason) context.addIssue({ code: 'custom', path: ['cron'], message: `Invalid cron expression: ${reason}` });
  if (!job.cron && !job.utc_time) context.addIssue({ code: 'custom', path: ['utc_time'], message: 'A daily time or cron expression is required' });
}).transform(job => ({ ...job, utc_time: job.utc_time ?? '00:00' }));

/** Error text for a rejected schedule: cron problems are explained, the rest stays generic. */
export const jobError = (error: z.ZodError) => error.issues.find(issue => issue.path[0] === 'cron')?.message ?? 'Invalid schedule';

export const runHistorySchema = z.object({
  source: z.enum(['scheduler', 'manual', 'workflow']).optional(),
  role: z.string().min(1).max(40).optional(),
  limit: z.coerce.number().int().positive().max(1_000_000).default(100)
});

/** The roles a ticket passes through. */
export const workflowRoles = ['clarify', 'implement', 'test', 'review', 'ux'] as const;

const modelChoice = z.looseObject({ provider: z.string().optional(), model: z.string().optional() });
const concurrency = z.record(z.string(), z.number().int().nonnegative());

/** Any subset of the manager settings (SettingsPatch in the contract). Unknown keys are rejected. */
export const settingsSchema = z.strictObject({
  paused: z.boolean(),
  limits: concurrency,
  providerLimits: concurrency,
  autoRetryQuota: z.boolean(),
  retryMinutes: z.number().nonnegative(),
  agentPermissions: z.looseObject({
    codexApproval: z.string().optional(), claudeMode: z.string().optional(), claudeAllowedTools: z.string().optional()
  }),
  'role:clarify': modelChoice, 'role:implement': modelChoice, 'role:test': modelChoice,
  'role:review': modelChoice, 'role:ux': modelChoice
}).partial();

export const resumableFlags = [
  'interrupted', 'cancelled', 'blocked', 'auth', 'quota', 'environment', 'model',
  'approval_needed', 'capability', 'checks_failed', 'merge_wait', 'stale', 'paused', 'pr_closed', 'prerequisite', 'failure'
];

/** Whether a human may resume the ticket. */
export function isResumable(ticket: Record<string, any>) {
  return resumableFlags.includes(ticket.flag) || (['question', 'needs_human'].includes(ticket.flag) && ticket.status !== 'draft');
}
