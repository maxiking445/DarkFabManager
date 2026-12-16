import { queueVersion, QUEUE_GROUPS, reorderQueue, workerCandidates } from './queue-order.ts';

/** The saved order of all waiting tickets in the ticket's status, or null when the ticket itself is not waiting. */
function waitingList(ticket: Record<string, any>) {
  if (!QUEUE_GROUPS.some(([status]) => status === ticket.status)) return null;
  const waiting = workerCandidates(ticket.status).filter(entry => entry.queue_position !== null);
  return waiting.some(entry => entry.id === ticket.id) ? waiting : null;
}

export function canMoveToTop(ticket: Record<string, any>) { return !!waitingList(ticket); }

/**
 * Puts a waiting ticket ahead of its project's other waiting tickets of the same status. Only the
 * project's own queue slots are permuted, so tickets of other projects keep their places.
 */
export function moveToTop(ticket: Record<string, any>): 'moved' | 'already_first' | 'not_waiting' {
  const waiting = waitingList(ticket);
  if (!waiting) return 'not_waiting';
  const own = waiting.filter(entry => entry.project_id === ticket.project_id).map(entry => Number(entry.id));
  if (own[0] === ticket.id) return 'already_first';
  const promoted = [Number(ticket.id), ...own.filter(id => id !== ticket.id)];
  const ids = waiting.map(entry => Number(entry.id));
  const order = ids.map(id => own.includes(id) ? promoted.shift()! : id);
  if (!reorderQueue(ticket.status, order, queueVersion(ids))) throw Error('Queue changed while reordering');
  return 'moved';
}
