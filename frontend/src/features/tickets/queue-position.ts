import type { QueueEntry, Run, Ticket } from '../../services/types.ts';

/** Flags a ticket may carry while it still waits for a worker (mirrors the server's queue). */
const WAITING_FLAGS = ['', 'dependency', 'repair', 'review_pending'];

/**
 * The ticket's entry in the server queue, or null. The workspace state can be newer than the last
 * queue answer, so an entry it contradicts (moved, blocked or running ticket) is dropped at once.
 */
export function queueEntryFor(entries: QueueEntry[], ticket: Ticket | undefined, runs: Run[]): QueueEntry | null {
  if (!ticket || !WAITING_FLAGS.includes(ticket.flag || '')) return null;
  if (runs.some(run => run.ticket_id === ticket.id && run.status === 'running')) return null;
  return entries.find(entry => entry.ticket_id === ticket.id && entry.status === ticket.status) ?? null;
}
