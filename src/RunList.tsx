import { Fragment, type ReactNode } from 'react';
import { routeHash } from './navigation';

export type Run = {
  id: number;
  ticket_id: number;
  job_title?: string;
  trigger_source?: 'manual'|'scheduled';
  role: string;
  provider: string;
  model: string;
  status: string;
};
export type RunEvent = { id: number; created_at: string; kind: string; message: string };

export function mergeEvents(saved: RunEvent[], live: RunEvent[]) {
  const lastId = saved.at(-1)?.id ?? 0;
  return [...saved, ...live.filter(event => event.id > lastId)];
}

type Props = {
  projectId: number;
  runs: Run[];
  selected: Run | null;
  events: RunEvent[];
  placeholder: string;
  cancel: (id: number) => void;
  badge: (status: string) => ReactNode;
};

export function RunList({projectId, runs, selected, events, placeholder, cancel, badge}: Props) {
  // Work history can link to runs outside the latest 100 returned by /state.
  const entries = selected && !runs.some(run => run.id === selected.id) ? [selected, ...runs] : runs;
  return <div className="list">{entries.map(run => {
    const expanded = run.id === selected?.id;
    return <Fragment key={run.id}>
      <div className="run-row">
        <a aria-expanded={expanded} href={routeHash('runs', projectId, expanded ? 0 : run.id)}>
          <strong>#{run.id} · {run.ticket_id?`DF-${run.ticket_id}`:'Global'}{run.trigger_source&&` · ${run.trigger_source==='manual'?'Manual':'Scheduled'} · ${run.job_title}`} · {run.role}</strong>
          <span>{run.provider} {run.model}</span>{badge(run.status)}
        </a>
        {run.status === 'running' && <button className="danger" onClick={() => cancel(run.id)}>Cancel</button>}
      </div>
      {expanded && <div className="panel">
        <h2>Live console · Run #{run.id}</h2>
        <pre className="log live-console">{events.map(e => `[${e.created_at}] ${e.kind}: ${e.message}`).join('\n') || placeholder}</pre>
      </div>}
    </Fragment>;
  })}</div>;
}
