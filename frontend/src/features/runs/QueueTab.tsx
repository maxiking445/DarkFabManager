import { useEffect, useRef, useState } from 'react';
import { api } from '../../services/client.ts';
import type { QueueEntry } from '../../services/types.ts';
import { Button } from '../../components/ui/index.ts';
import { Fa } from '../../components/ui/Fa.tsx';
import { faGripVertical } from '@fortawesome/free-solid-svg-icons';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { RoleMark } from '../shared/RoleMark.tsx';
import { jobHash, routeHash } from '../../lib/navigation.ts';
import { moveItem } from './queue-order.ts';

const GROUPS = [['ready_check', 'Ready Check'], ['todo', 'Todo'], ['test', 'Test'], ['review', 'Code Review']] as const;
type Status = typeof GROUPS[number][0];

/** Global job runs have no ticket and are named by their run. */
const entryName = (entry: QueueEntry) => entry.run_id ? `Run #${entry.run_id}` : `DF-${entry.ticket_id}`;

/** Tickets and global jobs that only wait for a free worker. Blocked tickets are not listed; they need a decision first. */
export function QueueTab() {
  const { state, projectId, setError } = useWorkspace();
  const [entries, setEntries] = useState<QueueEntry[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [dragged, setDragged] = useState<QueueEntry | null>(null);
  const busy = useRef(false);
  const request = useRef(0);
  const refocus = useRef<HTMLElement | null>(null);
  const paused = !!state.settings.paused;

  async function load() {
    const current = ++request.current;
    const next = await api.queue();
    // An answer that was overtaken by a newer request or a reorder is stale.
    if (current === request.current) setEntries(next);
  }

  // The board data reloads on every change and periodically, so the queue follows it.
  useEffect(() => {
    if (!busy.current) load().catch(e => setError(String(e)));
  }, [state]);

  // Moving a row in the DOM can drop keyboard focus; give it back to the used button.
  useEffect(() => {
    if (saving || !refocus.current) return;
    const button = refocus.current as HTMLButtonElement;
    refocus.current = null;
    if (!button.disabled) button.focus();
    else button.parentElement?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [saving, entries]);

  async function move(entry: QueueEntry, to: number) {
    if (busy.current || !entries) return;
    const group = entries.filter(item => item.status === entry.status);
    const from = group.findIndex(item => item.ticket_id === entry.ticket_id);
    if (from < 0 || to < 0 || to >= group.length || from === to) return;
    const ordered = moveItem(group, from, to).map((item, index) => ({ ...item, position: index + 1 }));
    const previous = entries;
    busy.current = true;
    request.current++;
    setSaving(true);
    setEntries(GROUPS.flatMap(([status]) => status === entry.status ? ordered : previous.filter(item => item.status === status)));
    try {
      setEntries(await api.reorderQueue(entry.status as Status, { ids: ordered.map(item => item.ticket_id), version: entry.version }));
    } catch (e) {
      setEntries(previous);
      setError(e instanceof Error ? e.message : String(e));
      await load().catch(() => {});
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  if (!entries) return <p className="muted">Loading…</p>;
  return <>
    {paused && <p className="muted">The scheduler is paused. Nothing starts until it is resumed.</p>}
    {!entries.length && <p className="muted">Nothing is waiting for a worker.</p>}
    {!!entries.length && <p className="muted">Workers pick up tickets from top to bottom. Drag a ticket or use Move up and Move down.</p>}
    {GROUPS.map(([status, label]) => {
      const group = entries.filter(entry => entry.status === status);
      if (!group.length) return null;
      return <section key={status} aria-label={label}>
        <h3>{label}</h3>
        <ol className="list queue-list">{group.map((entry, index) =>
          <li className={`list-row queue-row${dragged?.ticket_id === entry.ticket_id ? ' is-dragged' : ''}`} key={entry.ticket_id}
            draggable={!saving}
            onDragStart={event => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', entryName(entry)); setDragged(entry); }}
            onDragEnd={() => setDragged(null)}
            // Only rows of the same group accept the drop; status changes stay on the board.
            onDragOver={event => { if (dragged?.status === status) event.preventDefault(); }}
            onDrop={event => {
              if (dragged?.status !== status) return;
              event.preventDefault();
              setDragged(null);
              // The dragged entry may predate a refresh: save against the list on screen.
              const source = group.find(item => item.ticket_id === dragged.ticket_id);
              if (source) void move(source, index);
            }}>
            <span className="queue-handle" aria-hidden="true"><Fa icon={faGripVertical} /></span>
            <a href={entry.run_id ? routeHash('runs', projectId, entry.run_id) : routeHash('ticket', entry.project_id, entry.ticket_id)} draggable={false}>
              <strong>#{entry.position} · {entryName(entry)} · {entry.title}</strong>
              <small>{entry.reason}{entry.paused_until && ` · until ${new Date(entry.paused_until).toLocaleTimeString()}`}</small>
            </a>
            <div className="button-group">
              {!!entry.job_id && <a href={jobHash(projectId, entry.job_id)} draggable={false} aria-label={`Scheduled job ${entry.job_title}`}>Scheduled job</a>}
              <small>{entry.agent || 'Any available worker'}</small>
              <span className={'badge ' + entry.role}><RoleMark role={entry.role} /> {entry.role}</span>
              <Button aria-label={`Move ${entryName(entry)} up`} disabled={saving || index === 0}
                onClick={event => { refocus.current = event.currentTarget; void move(entry, index - 1); }}>Move up</Button>
              <Button aria-label={`Move ${entryName(entry)} down`} disabled={saving || index === group.length - 1}
                onClick={event => { refocus.current = event.currentTarget; void move(entry, index + 1); }}>Move down</Button>
            </div>
          </li>)}
        </ol>
      </section>;
    })}
  </>;
}
