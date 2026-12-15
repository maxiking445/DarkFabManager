// Request validation. The shapes mirror contract/openapi.yaml.
import { z } from 'zod';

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
  priority: z.number().int().min(1).max(4).optional(),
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
  utc_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  timezone: z.string().default('UTC').refine(value => {
    try { new Intl.DateTimeFormat('en-US', { timeZone: value }); return true; } catch { return false; }
  }),
  enabled: z.union([z.boolean(), z.number()]).optional()
});

export const settingKeys = [
  'paused', 'limits', 'providerLimits', 'autoRetryQuota', 'retryMinutes', 'agentPermissions',
  'role:clarify', 'role:implement', 'role:test', 'role:review', 'role:ux'
];

export const resumableFlags = [
  'interrupted', 'cancelled', 'blocked', 'auth', 'quota', 'environment', 'model',
  'approval_needed', 'capability', 'checks_failed', 'merge_wait', 'stale', 'paused', 'pr_closed', 'prerequisite', 'failure'
];
