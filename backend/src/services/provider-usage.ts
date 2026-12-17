import { tmpdir } from 'node:os';
import { command } from '../process.ts';
import { codexRequest } from '../models.ts';
import type { components } from '@darkfab/contract/schema';

/*
 * Account quota of the signed-in plan. Only two official sources exist, both using the CLI's own login:
 * - Codex: `account/rateLimits/read` of `codex app-server`
 *   https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md
 * - Claude: the plan limits printed by Claude Code's `/usage` command (no model request)
 *   https://code.claude.com/docs/en/costs
 * GitHub's `rate_limit` API describes request throttling, not a daily or weekly plan allowance, and Ollama has
 * no account quota API, so both stay unavailable. Nothing is ever estimated from local runs.
 */

export type ProviderUsage = components['schemas']['ProviderUsage'];
type Window = ProviderUsage['windows'][number];

export const USAGE_TTL = 5 * 60_000;

/** An error whose message is fixed text and therefore safe to show. CLI output never reaches the browser. */
class UsageError extends Error {}

const PERIODS: Record<number, Window['period']> = { 1440: 'daily', 10080: 'weekly' };

function window(period: Window['period'], scope: string, used: number, resetsAt: string | null): Window {
  return { period, scope, usedPercent: used, remainingPercent: Math.max(0, Math.round((100 - used) * 100) / 100), resetsAt };
}

/** Keeps the daily and weekly windows of an `account/rateLimits/read` result; shorter windows are neither. */
export function parseCodexUsage(result: any): Window[] {
  const buckets: any[] = Object.values(result?.rateLimitsByLimitId || {});
  if (!buckets.length && result?.rateLimits) buckets.push(result.rateLimits);
  return buckets.flatMap(bucket => [bucket?.primary, bucket?.secondary].flatMap(limit => {
    const period = PERIODS[limit?.windowDurationMins];
    const used = limit?.usedPercent;
    if (!period || typeof used !== 'number' || !Number.isFinite(used) || used < 0) return [];
    const reset = typeof limit.resetsAt === 'number' ? new Date(limit.resetsAt * 1000) : undefined;
    return [window(period, buckets.length > 1 ? String(bucket.limitName || bucket.limitId || '') : '', used, reset && !Number.isNaN(reset.getTime()) ? reset.toISOString() : null)];
  }));
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Reads "resets Dec 22, 6pm (UTC)". Anything else yields null rather than a guessed time. */
function claudeReset(text: string, now: Date): string | null {
  const match = /resets ([A-Z][a-z]{2}) (\d{1,2})(?:,| at) (\d{1,2})(?::(\d{2}))?\s*(am|pm) \((?:UTC|Etc\/UTC)\)/.exec(text);
  if (!match) return null;
  const [, monthName, day, hour, minute, half] = match;
  const month = MONTHS.indexOf(monthName.toLowerCase());
  if (month < 0) return null;
  const at = (year: number) => new Date(Date.UTC(year, month, Number(day), Number(hour) % 12 + (half === 'pm' ? 12 : 0), Number(minute || 0)));
  // The CLI prints no year; a reset lies ahead, so a date in the past belongs to next year.
  const year = now.getUTCFullYear();
  return (at(year).getTime() < now.getTime() - 86_400_000 ? at(year + 1) : at(year)).toISOString();
}

/** Keeps the "Current week" lines of `/usage`. The five-hour session and the local activity breakdown are not quota windows we show. */
export function parseClaudeUsage(text: string, now = new Date()): Window[] {
  return [...text.matchAll(/^Current week(?: \(([^)\n]+)\))?: (\d+(?:\.\d+)?)% used(.*)$/gm)]
    .map(([, scope, used, rest]) => window('weekly', scope || '', Number(used), claudeReset(rest, now)));
}

async function codexUsage(): Promise<Window[]> {
  const result = await codexRequest('account/rateLimits/read', undefined, 15000);
  if (!result) throw new UsageError('The Codex account query failed. Check that Codex is installed and signed in.');
  return parseCodexUsage(result);
}

async function claudeUsage(): Promise<Window[]> {
  const result = await command('claude', ['-p', '/usage', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config'],
    tmpdir(), 30000, undefined, undefined, undefined, { ...process.env, TZ: 'UTC' });
  const output = JSON.parse(result.stdout);
  // `num_turns` is 0 only when the CLI answered itself; model-written text must never be read as quota.
  if (result.code || output.is_error || output.num_turns !== 0 || typeof output.result !== 'string') throw new UsageError('The Claude usage command failed.');
  if (/last-known usage/i.test(output.result)) throw new UsageError('Claude could not refresh the plan limits.');
  return parseClaudeUsage(output.result);
}

const SOURCES: Record<string, { name: string; read: () => Promise<Window[]> } | null> = {
  codex: { name: 'Codex app-server account/rateLimits/read', read: codexUsage },
  claude: { name: 'Claude Code /usage', read: claudeUsage },
  ollama: null,
  github: null
};

type Entry = { windows: Window[]; updatedAt: string; failed: boolean };
const cache = new Map<string, Entry>();
const pending = new Map<string, Promise<ProviderUsage>>();
/** Counts `clearUsage` calls, so a query that started before one cannot store its answer. */
const generations = new Map<string, number>();

export const isUsageProvider = (provider: string) => Object.hasOwn(SOURCES, provider);

/** Forget a reading, for example when another account signs in. */
export function clearUsage(provider: string) {
  generations.set(provider, (generations.get(provider) || 0) + 1);
  cache.delete(provider);
  pending.delete(provider);
}

/** The cached reading for five minutes, otherwise (or with `refresh`) a new query. A failed query keeps the old reading, marked stale. */
export async function providerUsage(provider: string, refresh = false, now = () => new Date()): Promise<ProviderUsage> {
  const source = SOURCES[provider];
  if (!source) return { provider, status: 'unavailable', windows: [], updatedAt: null, stale: false, source: null, reason: 'This provider has no official daily or weekly usage source.' };
  const cached = cache.get(provider);
  const fresh = cached && !cached.failed && now().getTime() - Date.parse(cached.updatedAt) < USAGE_TTL
    && cached.windows.every(w => !w.resetsAt || Date.parse(w.resetsAt) > now().getTime());
  if (fresh && !refresh) return { provider, status: 'available', windows: cached.windows, updatedAt: cached.updatedAt, stale: false, source: source.name, reason: null };
  const running = pending.get(provider);
  if (running) return running;

  const generation = generations.get(provider);
  const current = () => generations.get(provider) === generation;
  const query = (async (): Promise<ProviderUsage> => {
    try {
      const windows = await source.read();
      if (!windows.length) {
        // A successful answer without limits replaces the old reading: the plan no longer reports them.
        if (current()) cache.delete(provider);
        return { provider, status: 'unavailable', windows: [], updatedAt: null, stale: false, source: source.name, reason: 'The provider reported no daily or weekly limit for this account.' };
      }
      const updatedAt = now().toISOString();
      if (current()) cache.set(provider, { windows, updatedAt, failed: false });
      return { provider, status: 'available', windows, updatedAt, stale: false, source: source.name, reason: null };
    } catch (error) {
      const previous = current() ? cache.get(provider) : undefined;
      if (previous) previous.failed = true;
      const reason = error instanceof UsageError ? error.message : 'The usage query failed or timed out.';
      return { provider, status: 'unavailable', windows: previous?.windows || [], updatedAt: previous?.updatedAt || null, stale: !!previous, source: source.name, reason };
    }
  })().finally(() => { if (current()) pending.delete(provider); });
  pending.set(provider, query);
  return query;
}
