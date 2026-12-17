import { Fragment } from 'react';
import type { RunEvent, RunSummary } from '../../services/types.ts';
import { Badge } from '../../components/ui/index.ts';
import { RoleMark } from '../shared/RoleMark.tsx';
import { routeHash } from '../../lib/navigation.ts';

/** A run as listed: the summary plus the job it came from, if any. */
export type RunListItem = RunSummary & {
  result?: { [key: string]: unknown };
  job_title?: string | null;
  trigger_source?: 'manual' | 'scheduled' | null;
};

/** Run statuses are stored as agent outcomes; "fail" is shown as "failed". */
export function runStatusLabel(status: string) { return status === 'fail' ? 'failed' : status; }

export type RunError = { summary: string; details: string[] };
/** Error summary and details for a run that failed, or that was blocked/cancelled with an error. Null when the run has none to show. */
export function runError(run: RunListItem): RunError | null {
  const failed = run.status === 'fail' || run.status === 'failed';
  if (!failed && !['blocked', 'cancelled', 'interrupted'].includes(run.status)) return null;
  const result = run.result ?? {};
  const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
  const summary = text(result.error) || text(result.summary);
  const details = [
    text(result.request) && `Request: ${text(result.request)}`,
    ...(Array.isArray(result.files) && result.files.length ? [`Files: ${result.files.join(', ')}`] : []),
    ...(Array.isArray(result.evidence) ? result.evidence.filter(x => typeof x === 'string' && x.trim()) : []),
    text(result.diagnostics)
  ].filter(Boolean) as string[];
  if (!summary && !details.length) {
    return failed ? { summary: 'No detailed error information was recorded for this run.', details: [] } : null;
  }
  return { summary: summary || 'No error summary was recorded.', details };
}

type Props = {
  projectId: number;
  runs: RunListItem[];
  selected: RunListItem | null;
  events: RunEvent[];
  placeholder: string;
  cancel: (id: number) => void;
};

export function RunList({ projectId, runs, selected, events, placeholder, cancel }: Props) {
  // Work history can link to runs outside the latest 100 returned by /state.
  const entries = selected && !runs.some(run => run.id === selected.id) ? [selected, ...runs] : runs;
  return <div className="list">{entries.map(run => {
    const expanded = run.id === selected?.id;
    return <Fragment key={run.id}>
      <div className="run-row">
        <a aria-expanded={expanded} href={routeHash('runs', projectId, expanded ? 0 : run.id)}>
          <strong>#{run.id} · {run.ticket_id ? `DF-${run.ticket_id}` : 'Global'}{run.trigger_source && ` · ${run.trigger_source === 'manual' ? 'Manual' : 'Scheduled'} · ${run.job_title}`} · <RoleMark role={run.role} />{run.role}</strong>
          <span>{run.provider} {run.model}</span><Badge status={runStatusLabel(run.status)} />
        </a>
        {run.status === 'running' && <button className="danger" onClick={() => cancel(run.id)}>Cancel</button>}
      </div>
      {expanded && <div className="panel">
        {(() => { const error = runError(run); return error && <div className="run-error" role="alert">
          <strong>Error summary</strong> <span>{error.summary}</span>
          {error.details.length > 0 && <pre className="log">{error.details.join('\n')}</pre>}
        </div>; })()}
        <h2>Live console · Run #{run.id}</h2>
        <pre className="log live-console">{events.map(e => `[${e.created_at}] ${e.kind}: ${e.message}`).join('\n') || placeholder}</pre>
      </div>}
    </Fragment>;
  })}</div>;
}
