import { href } from './navigation';
import { Fragment, type ReactNode } from 'react';

export type Run = {
  id: number;
  ticket_id: number;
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
  runs: Run[];
  selected: number;
  events: RunEvent[];
  placeholder: string;
  projectId: number;
  cancel: (id: number) => void;
  badge: (status: string) => ReactNode;
};

export function RunList({runs, selected, events, placeholder, projectId, cancel, badge}: Props) {
  return <div className="list">{runs.map(run => {
    const expanded = run.id === selected;
    return <Fragment key={run.id}>
      <div className="run-row">
        <a aria-expanded={expanded} href={href("runs", projectId, expanded ? undefined : run.id)}>
          <strong>#{run.id} · DF-{run.ticket_id} · {run.role}</strong>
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
