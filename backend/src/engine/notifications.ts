import { row, rows, parse } from '../db.ts';
import { cooldowns } from './cooldown.ts';
import { needsAttention } from './assignees.ts';

export type Severity = 'red' | 'yellow';
export type NotificationItem = {
  id: string; severity: Severity; kind: 'ticket' | 'run' | 'provider'; type: string; title: string;
  reasons: string[]; project_id: number; project_name: string; ticket_id: number; run_id: number;
  agent: string; created_at: string; link: string;
};

/** Flags that are an execution, test or check failure; they are red because a human must act. */
const failureFlags = new Set(['failure', 'checks_failed', 'pr_closed']);
/** Flags that are an intentional stop, not an issue to report. */
const silentFlags = new Set(['paused', 'cancelled']);
const flagLabels: Record<string, string> = {
  question: 'Open question', conflict: 'Merge conflict', needs_human: 'Needs human input', approval_needed: 'Approval needed',
  blocked: 'Blocked', capability: 'Missing agent capability', auth: 'Authentication required', model: 'Model unavailable',
  failure: 'Agent run failed', checks_failed: 'Checks failed', merge_wait: 'Waiting for merge', pr_closed: 'Pull request closed',
  stale: 'Stale', prerequisite: 'Missing prerequisite', quota: 'Quota or rate limit reached'
};
/** Flags that mean a run stopped; only these inherit red from a failed run, so a question never revives an old failure. */
const stoppedByFailure = new Set(['blocked', 'needs_human', 'capability', 'auth', 'model', 'prerequisite', 'approval_needed']);
const failedRun = new Set(['failed', 'fail']);
const oneLine = (text: unknown) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 240);

function runError(run: any) {
  const result = parse<any>(run.result, {});
  return oneLine(result.error || (failedRun.has(run.status) || run.status === 'blocked' ? result.summary : ''));
}

/** A blocked run is a failure when it threw, or when its structured outcome names a technical error. */
function isFailure(run: any) {
  if (failedRun.has(run.status)) return true;
  if (run.status !== 'blocked') return false;
  const { error, errorType } = parse<any>(run.result, {});
  return !!error || (!!errorType && errorType !== 'quota');
}

function agentName(run: any) {
  return String(parse<any>(run?.snapshot, {}).agent?.name || run?.provider || '');
}

/**
 * Everything that currently needs a human, derived from live state so a resolved issue disappears
 * on its own and nothing is stored that could go stale. One item per ticket, per ticketless run
 * and per provider pause.
 */
export function notifications(): NotificationItem[] {
  const items: NotificationItem[] = [];
  const projects = new Map(rows('SELECT id,name FROM projects').map(p => [p.id, p.name as string]));
  const quotaAgents: { provider: string; model: string }[] = [];

  for (const ticket of rows("SELECT * FROM tickets WHERE flag!='' AND status!='done' ORDER BY updated_at DESC,id DESC")) {
    if (silentFlags.has(ticket.flag) || !needsAttention(ticket)) continue;
    const latest = row('SELECT * FROM runs WHERE ticket_id=? ORDER BY id DESC LIMIT 1', ticket.id);
    if (ticket.flag === 'quota' && latest) quotaAgents.push({ provider: String(latest.provider || ''), model: String(latest.model || '') });
    // An unresolved failure stays active while a retry is queued or running, so judge by the last finished run.
    const finished = row("SELECT * FROM runs WHERE ticket_id=? AND status NOT IN ('queued','running','pending') AND resolved_at IS NULL ORDER BY id DESC LIMIT 1", ticket.id);
    const failed = !!finished && isFailure(finished) && stoppedByFailure.has(ticket.flag);
    const red = failureFlags.has(ticket.flag) || failed;
    const reasons = [flagLabels[ticket.flag] || ticket.flag];
    for (const extra of [oneLine(ticket.wait_reason), finished && (failed || red) ? runError(finished) : '']) {
      if (extra && !reasons.includes(extra)) reasons.push(extra);
    }
    items.push({
      id: `ticket:${ticket.id}`, severity: red ? 'red' : 'yellow', kind: 'ticket', type: ticket.flag, title: ticket.title,
      reasons, project_id: ticket.project_id, project_name: projects.get(ticket.project_id) ?? '', ticket_id: ticket.id,
      run_id: red && (finished || latest) ? (finished || latest)!.id : 0, agent: agentName(latest), created_at: ticket.updated_at,
      link: `#/ticket/${ticket.id}?project=${ticket.project_id}`
    });
  }

  // Ticketless (global) runs: failed until a later run of the same job succeeds or someone resolves it.
  for (const run of rows(`SELECT r.* FROM runs r WHERE r.ticket_id=0 AND r.status IN ('failed','fail','blocked') AND r.resolved_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM runs n WHERE n.ticket_id=0 AND n.job_id IS r.job_id AND n.id>r.id AND n.status IN ('done','pass'))
      ORDER BY r.id DESC`)) {
    items.push({
      id: `run:${run.id}`, severity: 'red', kind: 'run', type: 'run_failed', title: run.job_title || `Run ${run.id}`,
      reasons: [runError(run) || 'Scheduled run failed'], project_id: 0, project_name: '', ticket_id: 0, run_id: run.id,
      agent: agentName(run), created_at: run.ended_at || run.started_at || run.requested_at || '', link: `#/runs/${run.id}`
    });
  }

  // Provider pauses already shown through a quota-flagged ticket are the same issue.
  for (const pause of cooldowns()) {
    if (quotaAgents.some(a => a.provider === pause.provider && (!a.model || !pause.model || a.model === pause.model))) continue;
    items.push({
      id: `provider:${pause.provider}:${pause.model}`, severity: 'yellow', kind: 'provider', type: 'quota',
      title: `${pause.provider}${pause.model ? ` · ${pause.model}` : ''} is paused`, reasons: [pause.reason || 'Quota or rate limit reached'],
      project_id: 0, project_name: '', ticket_id: 0, run_id: 0, agent: pause.provider, created_at: pause.until,
      link: '#/settings/providers'
    });
  }
  items.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'red' ? -1 : 1));
  return items;
}

export function notificationSummary() {
  const items = notifications();
  return { count: items.length, severity: items.some(i => i.severity === 'red') ? 'red' : items.length ? 'yellow' : 'none', items };
}
