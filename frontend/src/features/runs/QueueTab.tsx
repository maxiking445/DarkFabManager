import { useEffect, useState } from 'react';
import { api } from '../../services/client.ts';
import type { QueueEntry } from '../../services/types.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { RoleMark } from '../shared/RoleMark.tsx';
import { routeHash } from '../../lib/navigation.ts';

/** Tickets that only wait for a free worker. Blocked tickets are not listed; they need a decision first. */
export function QueueTab() {
  const { state, setError } = useWorkspace();
  const [entries, setEntries] = useState<QueueEntry[] | null>(null);
  const paused = !!state.settings.paused;
  // The board data reloads on every ticket or run change, so the queue follows it.
  const signature = state.tickets.map(t => `${t.id}:${t.status}:${t.flag}`).join() + state.runs.map(r => `${r.id}:${r.status}`).join();

  useEffect(() => {
    api.queue().then(setEntries).catch(e => setError(String(e)));
  }, [signature, paused]);

  if (!entries) return <p className="muted">Loading…</p>;
  return <>
    {paused && <p className="muted">The scheduler is paused. Nothing starts until it is resumed.</p>}
    {!entries.length && <p className="muted">Nothing is waiting for a worker.</p>}
    <div className="list">{entries.map(entry =>
      <a className="list-row action-row" key={entry.ticket_id} href={routeHash('ticket', entry.project_id, entry.ticket_id)}>
        <div>
          <strong>#{entry.position} · DF-{entry.ticket_id} · {entry.title}</strong>
          <small>{entry.reason}{entry.paused_until && ` · until ${new Date(entry.paused_until).toLocaleTimeString()}`}</small>
        </div>
        <div className="button-group">
          <small>{entry.agent || 'Any available worker'}</small>
          <span className={'badge ' + entry.role}><RoleMark role={entry.role} /> {entry.role}</span>
        </div>
      </a>)}
    </div>
  </>;
}
