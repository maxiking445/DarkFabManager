import { row, rows, run } from '../db.ts';
import type { Role } from '../agents.ts';
import { classify } from '../process.ts';
import { update } from './events.ts';

export type Cooldown = { provider: string; model: string; until: string; reason: string; attempts: number; unverified: boolean };

const MIN = 60_000;
const backoffMs = (attempts: number) => Math.min(120, 5 * 2 ** (attempts - 1)) * MIN;
/** Upper bound for a reported reset time; long enough for weekly limits. */
const MAX_REPORTED_WAIT = 7 * 24 * 60 * MIN;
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

/**
 * Orders quota pauses against run starts, so an older overlapping run cannot undo a newer pause.
 * In memory is enough: a restart interrupts every run, and stored pauses then predate all new ones.
 */
let pauseSequence = 0;
const pausedAt = new Map<string, number>();
const agentKey = (provider: string, model: string) => JSON.stringify([provider, model]);
/** Taken when a run starts, and handed back when its result is recorded. */
export const pauseMark = () => pauseSequence;
const pausedSince = (provider: string, model: string, mark: number) => (pausedAt.get(agentKey(provider, model)) || 0) > mark;

/** Takes an agent (provider + model) out of dispatching until the provider should accept work again. */
export function pauseAgent(provider: string, model: string, message: string, now = new Date()): Cooldown {
  const attempts = Number(row('SELECT attempts FROM agent_cooldowns WHERE provider=? AND model=?', provider, model)?.attempts || 0) + 1;
  const reported = parseResetTime(message, now);
  // A reported reset time is trusted but kept within one minute and seven days.
  const wait = reported ? Math.min(MAX_REPORTED_WAIT, Math.max(MIN, reported.getTime() - now.getTime())) : backoffMs(attempts);
  const cooldown = { provider, model, until: new Date(now.getTime() + wait).toISOString(), reason: message.replace(/\s+/g, ' ').trim().slice(0, 240), attempts, unverified: false };
  run('INSERT OR REPLACE INTO agent_cooldowns(provider,model,until,reason,attempts,unverified) VALUES (?,?,?,?,?,0)', cooldown.provider, cooldown.model, cooldown.until, cooldown.reason, cooldown.attempts);
  pausedAt.set(agentKey(provider, model), ++pauseSequence);
  return cooldown;
}

/** An explicit retry ends the waiting time, not the pause: one trial run decides what happens next. */
export function retryCooldown(provider: string, model: string, now = new Date()) {
  run('UPDATE agent_cooldowns SET until=?,unverified=1 WHERE provider=? AND model=?', now.toISOString(), provider, model);
}

/** A trial that neither succeeded nor hit the limit proves nothing: wait longer before the next one. */
export function deferTrial(provider: string, model: string, mark: number, now = new Date()) {
  if (pausedSince(provider, model, mark)) return;
  const cooldown = row('SELECT until,attempts FROM agent_cooldowns WHERE provider=? AND model=?', provider, model);
  if (!cooldown || new Date(cooldown.until) > now) return;
  const attempts = Number(cooldown.attempts) + 1;
  run('UPDATE agent_cooldowns SET until=?,attempts=?,unverified=1 WHERE provider=? AND model=?', new Date(now.getTime() + backoffMs(attempts)).toISOString(), attempts, provider, model);
}

/**
 * Only a successful result confirms that the provider works again. Failed and blocked results
 * (authentication, network, limits, unclear answers) leave the pause in place.
 */
export function providerSucceeded(output: { outcome: string; errorType?: string }) {
  return output.outcome === 'pass' && !output.errorType;
}

/** Only call after a confirmed success. A pause recorded after the run started stays. */
export function clearCooldown(provider: string, model: string, mark: number) {
  if (pausedSince(provider, model, mark)) return;
  run('DELETE FROM agent_cooldowns WHERE provider=? AND model=?', provider, model);
}

/** Current pauses. After the waiting time is over, availability stays unverified until a trial succeeds. */
export const cooldowns = (now = new Date()) => rows('SELECT provider,model,until,reason,attempts,unverified FROM agent_cooldowns ORDER BY provider,model')
  .map(entry => ({ ...entry, unverified: !!entry.unverified || new Date(entry.until) <= now }) as Cooldown);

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
  const repairing = Number(current.repair_count) > 0;
  update(ticket.id, 'todo', repairing ? 'repair' : '');
}
