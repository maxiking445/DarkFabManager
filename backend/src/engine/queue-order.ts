import { createHash } from 'node:crypto';
import { db, onQueueChange, row, rows, transaction } from '../db.ts';
import type { Role } from '../agents.ts';
import { assignedAgent, missingCapabilities } from './context.ts';
import { activeTicketRun } from './assignees.ts';

export const QUEUE_GROUPS = [['ready_check', 'clarify'], ['todo', 'implement'], ['test', 'test'], ['review', 'review']] as const;
export type QueueStatus = typeof QUEUE_GROUPS[number][0];
/** Global jobs run with the implement role and wait in its queue. */
const GLOBAL_STATUS: QueueStatus = 'todo';

export function requiredDone(ticketId: number) {
  return !row("SELECT 1 FROM dependencies d JOIN tickets t ON t.id=d.depends_on WHERE d.ticket_id=? AND t.status!='done'", ticketId);
}

export function nextRole(ticket: Record<string, any>): Role {
  if (ticket.status === 'ready_check') return 'clarify';
  if (ticket.status === 'todo') return 'implement';
  return ticket.status === 'review' ? 'review' : 'test';
}

/** True when the ticket only waits for a free worker: not running, blocked or flagged. */
function isWaiting(ticket: Record<string, any>) {
  if (ticket.flag && !['dependency', 'repair', 'review_pending'].includes(ticket.flag)) return false;
  const role = nextRole(ticket);
  if (role !== 'clarify' && row('SELECT 1 FROM spec_conflicts WHERE ticket_id=?', ticket.id)) return false;
  // Without any reviewer the ticket stays listed, so the wait for one is visible.
  const unstaffed = role === 'review' && !assignedAgent(ticket, role);
  return !activeTicketRun(ticket.id) && (unstaffed || !missingCapabilities(ticket, role).length) && (role !== 'implement' || requiredDone(ticket.id));
}

/** All tickets of a status: first those that cannot start (the dispatcher flags them), then the waiting ones in their saved order. */
export function workerCandidates(status: string): Record<string, any>[] {
  syncQueueOrder();
  const tickets = rows(`SELECT t.*,q.position AS queue_position FROM tickets t LEFT JOIN queue_order q ON q.ticket_id=t.id AND q.status=t.status
    WHERE t.status=? ORDER BY q.position, t.approved_at, t.id`, status);
  if (status !== GLOBAL_STATUS) return tickets;
  // Queued global job runs have no ticket. They share the implement queue under the negated run id.
  const globals: Record<string, any>[] = rows(`SELECT r.*,q.position AS queue_position FROM runs r LEFT JOIN queue_order q ON q.ticket_id=-r.id AND q.status=?
    WHERE r.ticket_id=0 AND r.status='queued' ORDER BY r.id`, status)
    .map(record => ({ id: -Number(record.id), queue_position: record.queue_position, globalRun: record }));
  // Stable sort: tickets that cannot start have no position and stay in front.
  return [...tickets, ...globals].sort((a, b) => (a.queue_position ?? 0) - (b.queue_position ?? 0));
}

/**
 * Brings the saved order in line with the tickets: whoever stopped waiting is removed, whoever
 * started waiting is appended to the end. Tickets that are merely not loaded keep their place.
 */
export function syncQueueOrder() {
  const saved = new Map(rows('SELECT ticket_id,status FROM queue_order').map(entry => [entry.ticket_id, entry.status]));
  const tickets = rows(`SELECT * FROM tickets WHERE status IN ('ready_check','todo','test','review') OR id IN (SELECT ticket_id FROM queue_order)
    ORDER BY approved_at, id`);
  for (const ticket of tickets) {
    const waiting = QUEUE_GROUPS.some(([status]) => status === ticket.status) && isWaiting(ticket);
    const current = saved.get(ticket.id);
    if (current !== undefined && (!waiting || current !== ticket.status)) db.prepare('DELETE FROM queue_order WHERE ticket_id=?').run(ticket.id);
    if (waiting && current !== ticket.status) {
      append(ticket.id, ticket.status);
    }
  }
  db.prepare("DELETE FROM queue_order WHERE ticket_id<0 AND -ticket_id NOT IN (SELECT id FROM runs WHERE ticket_id=0 AND status='queued')").run();
  for (const record of rows("SELECT id FROM runs WHERE ticket_id=0 AND status='queued' ORDER BY id")) {
    if (!saved.has(-record.id)) append(-record.id, GLOBAL_STATUS);
  }
}

function append(id: number, status: string) {
  db.prepare('INSERT INTO queue_order(ticket_id,status,position) SELECT ?,?,COALESCE(MAX(position),0)+1 FROM queue_order').run(id, status);
}
onQueueChange(syncQueueOrder);

/** Changes whenever the waiting tickets of a status or their order change. */
export function queueVersion(ids: number[]) {
  return createHash('sha1').update(ids.join()).digest('hex').slice(0, 16);
}

/**
 * Saves a new order for the complete waiting list of one status. The tickets swap places
 * among themselves. Returns false when the list or version no longer matches.
 */
export function reorderQueue(status: QueueStatus, ids: number[], version: string): boolean {
  return transaction(() => {
    const current = workerCandidates(status).filter(ticket => ticket.queue_position !== null);
    const currentIds = current.map(ticket => Number(ticket.id));
    if (version !== queueVersion(currentIds) || ids.length !== currentIds.length || new Set(ids).size !== ids.length
      || !ids.every(id => currentIds.includes(id))) return false;
    ids.forEach((id, index) => db.prepare('UPDATE queue_order SET position=? WHERE ticket_id=?').run(current[index].queue_position, id));
    return true;
  });
}
