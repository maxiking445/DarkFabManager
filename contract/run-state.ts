// Run taxonomy shared by backend and frontend: how a run executed, and separately what the agent concluded.
export const RUN_STATUSES = ['queued', 'running', 'complete', 'failed', 'cancelled', 'blocked'] as const;
export const RUN_VERDICTS = ['pass', 'test_failed', 'review_rejected', 'repair_requested'] as const;
export type RunStatus = typeof RUN_STATUSES[number];
export type RunVerdict = typeof RUN_VERDICTS[number];

export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
  queued: 'Queued', running: 'Running', complete: 'Complete', failed: 'Failed', cancelled: 'Cancelled', blocked: 'Blocked'
};
export const RUN_VERDICT_LABELS: Record<RunVerdict, string> = {
  pass: 'Passed', test_failed: 'Test failed', review_rejected: 'Review rejected', repair_requested: 'Repair requested'
};

/** Verdict of a run whose agent finished its work with a negative result. */
export function negativeVerdict(role: string): RunVerdict {
  return role === 'test' ? 'test_failed' : role === 'review' ? 'review_rejected' : 'repair_requested';
}

/** The one badge of a run: a completed negative verdict names itself, everything else shows the execution state. */
export function runBadge(run: { status: string; verdict?: string | null }) {
  const negative = run.status === 'complete' && run.verdict && run.verdict !== 'pass';
  const key = negative ? run.verdict! : run.status;
  const label = (negative ? RUN_VERDICT_LABELS[key as RunVerdict] : RUN_STATUS_LABELS[key as RunStatus]) ?? key.replaceAll('_', ' ');
  return { key, label };
}
