import { row, rows, run } from '../db.ts';
import type { Role } from '../agents.ts';
import { update } from './events.ts';

export type Cooldown = { provider: string; model: string; until: string; reason: string; attempts: number };

const MIN = 60_000;
const UNIT_MS: Record<string, number> = { s: 1000, m: MIN, h: 60 * MIN };
const unitOf = (text: string) => UNIT_MS[text[0].toLowerCase()];

/** Reads "try again in 2 hours 5 minutes", "retry after 30 seconds" or "resets at 14:30" from a provider error. */
export function parseResetTime(message: string, now = new Date()): Date | undefined {
  const relative = /\b(?:in|after)\s+((?:\d+(?:\.\d+)?\s*(?:hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b[\s,and]*){1,4})/i.exec(message);
  if (relative) {
    let total = 0;
    for (const [, amount, unit] of relative[1].matchAll(/(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/gi)) total += Number(amount) * unitOf(unit);
    if (total > 0) return new Date(now.getTime() + total);
  }
  const header = /retry-after[:\s]+(\d+)/i.exec(message);
  if (header) return new Date(now.getTime() + Number(header[1]) * 1000);
  const clock = /\b(?:at|until)\s+(\d{1,2}):(\d{2})\s*(am|pm)?/i.exec(message);
  if (clock) {
    let hours = Number(clock[1]);
    if (clock[3]?.toLowerCase() === 'pm' && hours < 12) hours += 12;
    if (clock[3]?.toLowerCase() === 'am' && hours === 12) hours = 0;
    const at = new Date(now);
    at.setHours(hours, Number(clock[2]), 0, 0);
    if (at <= now) at.setDate(at.getDate() + 1);
    return at;
  }
}

/** Takes an agent (provider + model) out of dispatching until the provider should accept work again. */
export function pauseAgent(provider: string, model: string, message: string, now = new Date()): Cooldown {
  const attempts = Number(row('SELECT attempts FROM agent_cooldowns WHERE provider=? AND model=?', provider, model)?.attempts || 0) + 1;
  const reported = parseResetTime(message, now);
  const backoff = Math.min(120, 5 * 2 ** (attempts - 1)) * MIN;
  // A reported reset time is trusted but kept within one minute and six hours.
  const wait = reported ? Math.min(6 * 60 * MIN, Math.max(MIN, reported.getTime() - now.getTime())) : backoff;
  const cooldown = { provider, model, until: new Date(now.getTime() + wait).toISOString(), reason: message.replace(/\s+/g, ' ').trim().slice(0, 240), attempts };
  run('INSERT OR REPLACE INTO agent_cooldowns(provider,model,until,reason,attempts) VALUES (?,?,?,?,?)', cooldown.provider, cooldown.model, cooldown.until, cooldown.reason, cooldown.attempts);
  return cooldown;
}

export function clearCooldown(provider: string, model: string) {
  run('DELETE FROM agent_cooldowns WHERE provider=? AND model=?', provider, model);
}

export const cooldowns = () => rows('SELECT provider,model,until,reason,attempts FROM agent_cooldowns ORDER BY provider,model') as Cooldown[];

/**
 * Why work for this agent must not start now, or undefined when it may.
 * After the pause expires exactly one run is let through as a probe; the rest waits for its result.
 */
export function pauseReason(provider: string, model: string, now = new Date()): { reason: string; until?: string } | undefined {
  const cooldown = row('SELECT * FROM agent_cooldowns WHERE provider=? AND model=?', provider, model) as Cooldown | undefined;
  if (!cooldown) return;
  if (new Date(cooldown.until) > now) return { reason: cooldown.reason, until: cooldown.until };
  if (row("SELECT 1 FROM runs WHERE status='running' AND provider=? AND model=?", provider, model)) return { reason: 'Checking whether the provider accepts work again' };
}

/**
 * A quota error is not the ticket's fault: pause the agent and put the work back in line.
 * Implementation work returns from Progress to Todo; other roles keep their column and flag.
 */
export function requeueAfterQuota(runId: number, ticket: any, role: Role, message: string) {
  const record = row('SELECT provider,model FROM runs WHERE id=?', runId)!;
  pauseAgent(record.provider, record.model, message);
  if (role !== 'implement') return;
  const current = row('SELECT repair_count FROM tickets WHERE id=?', ticket.id)!;
  // The dispatcher counted this attempt as a repair round when it started; a quota stop must not use one up.
  const repairing = Number(current.repair_count) > 0;
  if (repairing) run('UPDATE tickets SET repair_count=repair_count-1 WHERE id=?', ticket.id);
  update(ticket.id, 'todo', repairing ? 'repair' : '');
}
