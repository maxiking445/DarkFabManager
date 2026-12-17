import { row, rows, run } from '../db.ts';
import { activeTicketRun } from './assignees.ts';
import { comment, update } from './events.ts';

/** Automatic attempts before a ticket is handed to a human. */
export const RETRY_LIMIT = 5;
const BACKOFF_MINUTES = [1, 5, 15, 30, 60];
const RETRYABLE = ['environment', 'failure', 'blocked', 'interrupted', 'merge_wait', 'checks_failed'];
/** Refusals that will be the same on every attempt. */
const PERMANENT = /refusing to allow an? [\w ]+ to create or update workflow|protected branch|GH006|repository rule violations|review is required|Invalid DarkFab summary markers|too long for the DarkFab summary|DarkFab updated the pull request description but could not verify|description kept changing while DarkFab/i;

/** A real blockade: nothing runs for this ticket until a human has answered. */
export function needHuman(ticketId: number, status: string, message: string, flag = 'needs_human') {
  if (flag === 'needs_human') comment(ticketId, 'Manager', `Human clarification needed: ${message}`);
  update(ticketId, status, flag, `Human clarification needed: ${message}`);
}

/** Handles a technical error: solvable ones get a retry time on the ticket, everything else stops it. */
export function failTicket(ticketId: number, status: string, category: string, message: string, now = new Date()) {
  if (category === 'cancelled' || category === 'quota') return update(ticketId, status, category, message);
  // Categories such as a missing login keep their own flag, so the ticket says what is missing.
  if (!RETRYABLE.includes(category)) return needHuman(ticketId, status, message, category);
  if (PERMANENT.test(message)) return needHuman(ticketId, status, message);
  const attempt = Number(row('SELECT retry_count FROM tickets WHERE id=?', ticketId)?.retry_count || 0) + 1;
  if (attempt > RETRY_LIMIT) return needHuman(ticketId, status, `Still failing after ${RETRY_LIMIT} automatic retries. ${message}`);
  run('UPDATE tickets SET retry_count=? WHERE id=?', attempt, ticketId);
  const at = new Date(now.getTime() + BACKOFF_MINUTES[attempt - 1] * 60_000).toISOString();
  update(ticketId, status, category, message, at);
}

/** Repairs tickets that no worker would ever pick up again, for example after a crash or from an older version. */
export function healStuckTickets(now = new Date()) {
  for (const ticket of rows("SELECT * FROM tickets WHERE status IN ('ready_check','todo','progress','test') AND retry_at=''")) {
    if (activeTicketRun(ticket.id)) continue;
    if (RETRYABLE.includes(ticket.flag)) {
      if (PERMANENT.test(ticket.wait_reason)) needHuman(ticket.id, ticket.status, ticket.wait_reason);
      else update(ticket.id, ticket.status, ticket.flag, ticket.wait_reason, now.toISOString());
    } else if (ticket.flag === 'stale' && !ticket.wait_reason.startsWith('Requirements changed')) {
      update(ticket.id, ticket.status);
    } else if (ticket.status === 'progress' && !ticket.flag &&
        !row("SELECT 1 FROM ticket_assignees WHERE ticket_id=? AND kind='human' AND manual=1", ticket.id)) {
      update(ticket.id, 'todo');
    }
  }
}
