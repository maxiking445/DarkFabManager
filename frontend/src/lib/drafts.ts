import type { AgentDraft, JobDraft, ProjectDraft, TicketDraft } from '../services/types.ts';

export function emptyProject(): ProjectDraft {
  return {
    id: 0, name: '', key: '', key_aliases: [], repo_path: '', github_repo: '', target_branch: 'main',
    definition: {
      purpose: '', audience: '', behavior: '', scope: '', boundaries: '', languages: '', frameworks: '', runtime: '',
      packageManager: '', database: '', architecture: '', conventions: '', installCommand: '', startCommand: '',
      buildCommand: '', testCommand: '', testEnvironment: '', qualityRules: '', requiredChecks: [], workerLimit: 2,
      mergeMethod: 'squash', codeReview: false, notes: ''
    }
  };
}

export function emptyTicket(projectId: number): TicketDraft {
  return {
    id: 0, project_id: projectId, title: '', description: '', acceptance: '', instructions: '', test_instructions: '',
    ticket_type: 'feature', desired_behavior: '', unacceptable_behavior: '', agent_assignments: {}, review_agents: [],
    required_capabilities: {}, status: 'draft', flag: '', wait_reason: '', role_models: {},
    check_config: {}, revision: 1, pr_url: '', repair_count: 0
  };
}

export function emptyAgent(): AgentDraft {
  return {
    name: '', roles: [], provider: '', model: '', avatar: 'fox', instructions: '', capabilities: '',
    permissions: {}, enabled: true, thinking_level: 'medium'
  };
}

export function emptyJob(): JobDraft {
  return {
    scope: 'global', project_id: null, agent_id: null, title: '', instructions: '', utc_time: '03:00', cron: '',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', enabled: 1
  };
}
