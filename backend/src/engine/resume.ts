import { rows } from '../db.ts';
import { activeTicketRun, resumeFlag } from './assignees.ts';
import { roleSettings } from './context.ts';
import { cooldowns, retryCooldown } from './cooldown.ts';
import { dispatchWorkers } from './dispatch.ts';
import { setting, update } from './events.ts';
import { providerDisabled } from './providers.ts';
import { nextRole } from './queue-order.ts';

/**
 * Lets every paused model of an enabled provider try one job again and dispatches what is eligible.
 * Nothing is reported as recovered here: a pause only disappears when such a job succeeds.
 */
export function resumeAll() {
  let retried = 0;
  for (const { provider, model } of cooldowns()) {
    if (providerDisabled(provider)) continue;
    retryCooldown(provider, model);
    retried++;
  }
  // Tickets still flagged with a quota error would never be picked up again.
  for (const ticket of rows("SELECT * FROM tickets WHERE flag='quota' AND status IN ('ready_check','todo','progress','test')")) {
    if (activeTicketRun(ticket.id)) continue;
    const status = ticket.status === 'progress' ? 'todo' : ticket.status;
    const flag = resumeFlag(ticket);
    if (providerDisabled(roleSettings(ticket, nextRole({ ...ticket, status, flag })).provider)) continue;
    update(ticket.id, status, flag);
  }
  const schedulerPaused = setting('paused') === 'true';
  if (!schedulerPaused) dispatchWorkers();
  return { retried, schedulerPaused };
}
