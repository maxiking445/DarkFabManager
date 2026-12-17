import type { components } from '@darkfab/contract/schema';

export type ProviderUsage = components['schemas']['ProviderUsage'];

export const USAGE_TTL = 5 * 60_000;

/** When a reading expires: after five minutes, or earlier once a window in it resets. */
export function staleAt(usage: ProviderUsage) {
  if (!usage.updatedAt) return null;
  return Math.min(Date.parse(usage.updatedAt) + USAGE_TTL, ...usage.windows.flatMap(w => w.resetsAt === null ? [] : [Date.parse(w.resetsAt)]));
}

/** A reading is stale after a failed query or once it has expired. */
export function isStale(usage: ProviderUsage, now: number) {
  const expiry = staleAt(usage);
  return usage.stale || expiry !== null && now >= expiry;
}

/** What is left to show when DarkFab itself could not be asked: the previous reading, marked stale. */
export function failedUsage(provider: string, previous: ProviderUsage | null): ProviderUsage {
  return {
    provider, status: 'unavailable', windows: previous?.windows ?? [], updatedAt: previous?.updatedAt ?? null,
    stale: !!previous?.updatedAt, source: previous?.source ?? null, reason: 'Could not reach DarkFab.'
  };
}
