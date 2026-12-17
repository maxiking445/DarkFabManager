import type { Providers } from '../services/types.ts';

export type ProviderState = { status: string; label: string };

/** Everything that currently keeps a provider from working, each shown independently of the manual switch. */
export function providerStates(provider: Providers[string]): ProviderState[] {
  const states: ProviderState[] = [];
  if (provider.enabled === false) states.push({ status: 'disabled', label: 'Disabled' });
  if (!provider.available) states.push({ status: 'unavailable', label: 'Unavailable' });
  else if (provider.authenticated === false) states.push({ status: 'auth', label: 'Authentication required' });
  if (provider.paused?.some(pause => !pause.unverified)) states.push({ status: 'quota', label: 'Quota paused' });
  if (provider.paused?.some(pause => pause.unverified)) states.push({ status: 'unverified', label: 'Unverified' });
  return states;
}

export function pauseText(pause: NonNullable<Providers[string]['paused']>[number], now = new Date()) {
  const name = pause.model || 'Default model';
  const until = new Date(pause.until);
  const when = until > now ? `Next retry ${until.toLocaleString()}` : 'One eligible job may try it now';
  const state = pause.unverified ? 'availability is unverified' : 'quota paused';
  return `${name}: ${state}. ${when} (attempt ${pause.attempts}). ${pause.reason}`;
}
