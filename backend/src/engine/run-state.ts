// Translates what happened during an agent run into its execution state and verdict.
import { negativeVerdict, type RunStatus, type RunVerdict } from '@darkfab/contract/run-state';
import type { AgentOutput } from '../agents.ts';
import { run, json } from '../db.ts';

/** Problems that only go away once somebody or something outside the run has acted. */
const AWAITING_INTERVENTION = ['auth', 'quota', 'approval_needed', 'prerequisite', 'model'];

export function executionStatus(out: AgentOutput): RunStatus {
  if (out.outcome !== 'blocked') return 'complete';
  // The agent produced no reliable result at all, whatever its output happens to mention.
  if (out.executionError) return out.errorType === 'quota' ? 'blocked' : 'failed';
  // Without an error type the agent itself declared that it cannot continue.
  return !out.errorType || AWAITING_INTERVENTION.includes(out.errorType) ? 'blocked' : 'failed';
}

/** Execution state of a run that ended with an exception. */
export function errorStatus(category: string): RunStatus {
  if (category === 'cancelled') return 'cancelled';
  return AWAITING_INTERVENTION.includes(category) ? 'blocked' : 'failed';
}

export function verdict(role: string, out: AgentOutput): RunVerdict | null {
  if (out.outcome === 'blocked') return null;
  return out.outcome === 'pass' ? 'pass' : negativeVerdict(role);
}

export function finishRun(id: number, status: RunStatus, result: unknown, runVerdict: RunVerdict | null = null) {
  run('UPDATE runs SET status=?,verdict=?,result=?,ended_at=CURRENT_TIMESTAMP WHERE id=?', status, runVerdict, json(result), id);
}
