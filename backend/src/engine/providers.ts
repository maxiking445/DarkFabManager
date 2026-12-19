import { parse, run } from '../db.ts';
import { setting } from './events.ts';

/** Providers that run agents and can be switched off by hand. GitHub is not one of them. */
export const AGENT_PROVIDERS = ['codex', 'claude', 'ollama'];

export const disabledProviders = () => parse<string[]>(setting('disabledProviders'), []);
export const providerDisabled = (provider: string) => disabledProviders().includes(provider);

/** The global, persisted manual switch. It only affects new work; running runs finish. */
export function setProviderEnabled(provider: string, enabled: boolean) {
  const others = disabledProviders().filter(name => name !== provider);
  run("INSERT INTO settings(key,value) VALUES ('disabledProviders',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    JSON.stringify(enabled ? others : [...others, provider]));
}
