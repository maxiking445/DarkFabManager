import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { api } from '../../services/client.ts';
import type { QueueEntry } from '../../services/types.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { BOARD_COLUMNS, ROLE_LABELS } from '../../lib/labels.ts';
import { routeHash } from '../../lib/navigation.ts';
import { RoleMark } from '../shared/RoleMark.tsx';
import { queueEntryFor } from './queue-position.ts';

type FollowLink = (event: MouseEvent<HTMLAnchorElement>) => void;

export function QueuePositionNotice({ entry, onFollow }: { entry: QueueEntry; onFollow: FollowLink }) {
  return <section className="queue-position" aria-label="Queue position">
    <strong>#{entry.position} in the {BOARD_COLUMNS.find(([status]) => status === entry.status)?.[1] ?? entry.status} queue</strong>
    <span><RoleMark role={entry.role} /> {ROLE_LABELS[entry.role] ?? entry.role}</span>
    <small>{entry.reason}{entry.paused_until && ` · until ${new Date(entry.paused_until).toLocaleTimeString()}`}</small>
    <a href={routeHash('runs', entry.project_id, 'queue')} onClick={onFollow}>Waiting for a worker</a>
  </section>;
}

/** Where the open ticket stands in the worker queue; renders nothing while it is not waiting. */
export function QueuePosition({ ticketId, onFollow }: { ticketId: number; onFollow: FollowLink }) {
  const { state } = useWorkspace();
  const [entries, setEntries] = useState<QueueEntry[]>([]);
  const requested = useRef(0);
  const applied = useRef(0);

  async function load() {
    const current = ++requested.current;
    // A failed request clears the position instead of leaving an outdated one.
    const next = await api.queue().catch(() => []);
    // A newer answer already arrived. Slow answers still count, so polling cannot starve them.
    if (current < applied.current) return;
    applied.current = current;
    setEntries(next);
  }

  useEffect(() => { void load(); }, [state, ticketId]);
  useEffect(() => {
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, []);

  const entry = queueEntryFor(entries, state.tickets.find(ticket => ticket.id === ticketId), state.runs);
  return entry && <QueuePositionNotice entry={entry} onFollow={onFollow} />;
}
