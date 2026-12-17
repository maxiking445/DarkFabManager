import { Fragment } from 'react';
import type { RunEvent, RunSummary } from '../../services/types.ts';
import type { RUN_STATUSES, RUN_VERDICTS } from '@darkfab/contract/run-state';
import { RunBadge, RunFindings } from './RunResult.tsx';
import { RoleMark } from '../shared/RoleMark.tsx';
import { routeHash } from '../../lib/navigation.ts';

/** A run as listed: the summary plus the job it came from, if any. */
export type RunListItem = RunSummary & {
  job_title?: string | null;
  trigger_source?: 'manual' | 'scheduled' | null;
};

type Props = {
  projectId: number;
  runs: RunListItem[];
  selected: RunListItem | null;
  events: RunEvent[];
  placeholder: string;
  cancel: (id: number) => void;
  filter?: RunFilter;
};

/** Empty values do not restrict; both filters apply together. */
export type RunFilter = { status: '' | typeof RUN_STATUSES[number]; verdict: '' | typeof RUN_VERDICTS[number] };

export function RunList({ projectId, runs, selected, events, placeholder, cancel, filter }: Props) {
  // Work history can link to runs outside the latest 100 returned by /state.
  const all = selected && !runs.some(run => run.id === selected.id) ? [selected, ...runs] : runs;
  const entries = all.filter(run => (!filter?.status || run.status === filter.status) && (!filter?.verdict || run.verdict === filter.verdict));
  return <div className="list">{entries.map(run => {
    const expanded = run.id === selected?.id;
    return <Fragment key={run.id}>
      <div className="run-row">
        <a aria-expanded={expanded} href={routeHash('runs', projectId, expanded ? 0 : run.id)}>
          <strong>#{run.id} · {run.ticket_id ? `DF-${run.ticket_id}` : 'Global'}{run.trigger_source && ` · ${run.trigger_source === 'manual' ? 'Manual' : 'Scheduled'} · ${run.job_title}`} · <RoleMark role={run.role} />{run.role}</strong>
          <span>{run.provider} {run.model}</span><RunBadge run={run} />
        </a>
        {run.status === 'running' && <button className="danger" onClick={() => cancel(run.id)}>Cancel</button>}
      </div>
      {expanded && <div className="panel">
        <RunFindings run={run} />
        <h2>Live console · Run #{run.id}</h2>
        <pre className="log live-console">{events.map(e => `[${e.created_at}] ${e.kind}: ${e.message}`).join('\n') || placeholder}</pre>
      </div>}
    </Fragment>;
  })}</div>;
}
