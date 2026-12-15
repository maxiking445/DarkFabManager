import { row, parse } from '../db.ts';
import type { Role } from '../agents.ts';
import { assignedAgent, missingCapabilities, project, roleSettings } from './context.ts';
import { pauseReason } from './cooldown.ts';
import { setting } from './events.ts';
import { active, requiredDone, workerCandidates } from './dispatch.ts';

export type QueueEntry = {
  ticket_id: number; project_id: number; title: string; status: string; role: string;
  agent: string | null; position: number; reason: string; paused_until: string | null;
};

/** Tickets that only wait for a free worker, in the order dispatchWorkers() picks them. Blocked or flagged tickets are not part of the queue. */
export function queue(): QueueEntry[] {
  const paused = setting('paused') === 'true';
  const limits = parse<any>(setting('limits'), { clarify: 1, implement: 2, test: 1 });
  const providerLimits = parse<any>(setting('providerLimits'), {});
  const entries: QueueEntry[] = [];
  for (const [status, baseRole] of [['ready_check', 'clarify'], ['todo', 'implement'], ['test', 'test']] as const) {
    const limit = Number(limits[baseRole] || 0);
    const busy = active(baseRole) + (baseRole === 'test' ? active('review') : 0);
    let free = Math.max(0, limit - busy);
    let position = 0;
    for (const ticket of workerCandidates(status)) {
      if (ticket.flag && !['dependency', 'repair', 'review_pending'].includes(ticket.flag)) continue;
      const role: Role = baseRole === 'test' && ticket.flag === 'review_pending' ? 'review' : baseRole;
      if (baseRole !== 'clarify' && row('SELECT 1 FROM spec_conflicts WHERE ticket_id=?', ticket.id)) continue;
      if (missingCapabilities(ticket, role).length) continue;
      if (role === 'implement' && !requiredDone(ticket.id)) continue;
      position++;
      const { provider, model } = roleSettings(ticket, role);
      const pause = pauseReason(provider, model);
      const agent = assignedAgent(ticket, role)?.name ?? null;
      const projectLimit = Number(parse<any>(project(ticket).definition, {}).workerLimit || 2);
      let reason = 'Next in line, starts within seconds';
      if (paused) reason = 'Scheduler is paused';
      else if (pause) reason = `${agent || provider} is paused: ${pause.reason}`;
      else if (free <= 0) reason = limit ? `Waiting for a free ${baseRole} worker (${busy}/${limit} busy)` : `No ${baseRole} worker slots configured`;
      else if (role === 'implement' && Number(row("SELECT COUNT(*) AS n FROM runs r JOIN tickets t ON t.id=r.ticket_id WHERE r.status='running' AND r.role='implement' AND t.project_id=?", ticket.project_id)?.n || 0) >= projectLimit) reason = `Project worker limit reached (${projectLimit})`;
      else if (providerLimits[provider] && Number(row("SELECT COUNT(*) AS n FROM runs WHERE status='running' AND provider=?", provider)?.n || 0) >= Number(providerLimits[provider])) reason = `Provider limit reached for ${provider}`;
      else free--;
      entries.push({ ticket_id: ticket.id, project_id: ticket.project_id, title: ticket.title, status, role,
        agent, position, reason, paused_until: !paused && pause?.until ? pause.until : null });
    }
  }
  return entries;
}
