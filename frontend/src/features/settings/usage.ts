import type { components } from '@darkfab/contract/schema';

export type ProviderUsage = components['schemas']['ProviderUsage'];

export const USAGE_TTL = 5 * 60_000;

/** A reading is stale after a failed query, after five minutes, or once a window in it has reset. */
export function isStale(usage: ProviderUsage, now: number) {
  if (usage.stale) return true;
  if (!usage.updatedAt) return false;
  return now - Date.parse(usage.updatedAt) >= USAGE_TTL || usage.windows.some(w => w.resetsAt !== null && Date.parse(w.resetsAt) <= now);
}

/** What is left to show when DarkFab itself could not be asked: the previous reading, marked stale. */
export function failedUsage(provider: string, previous: ProviderUsage | null): ProviderUsage {
  return {
    provider, status: 'unavailable', windows: previous?.windows ?? [], updatedAt: previous?.updatedAt ?? null,
    stale: !!previous?.updatedAt, source: previous?.source ?? null, reason: 'Could not reach DarkFab.'
  };
}
