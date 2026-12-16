import { providerStatus, type ProviderStatus } from '../agents.ts';
import { rows } from '../db.ts';

/** How long a probe result is trusted. */
const TTL = 30_000;
const problems = new Map<string, ProviderStatus>();
let probe: ((provider: string) => Promise<ProviderStatus>) | undefined;
let checkedAt = 0;

/** Turns on live provider checks. Without it every provider counts as reachable. */
export function monitorProviders(check: (provider: string) => Promise<ProviderStatus> = providerStatus) {
  probe = check;
  checkedAt = 0;
  problems.clear();
}

/** Probes the providers of all enabled agents. */
export async function refreshProviderHealth(now = Date.now()) {
  if (!probe || now - checkedAt < TTL) return;
  const providers = rows("SELECT DISTINCT provider FROM agent_profiles WHERE enabled=1 AND provider!=''").map(entry => String(entry.provider));
  const results = await Promise.all(providers.map(async provider => [provider, await probe!(provider)] as const));
  problems.clear();
  for (const [provider, status] of results) problems.set(provider, status);
  checkedAt = now;
}

/** Why the provider or model cannot take work right now, according to the last probe. */
export function providerProblem(provider: string, model: string): string | undefined {
  const status = problems.get(provider);
  if (!status) return;
  if (!status.available) return `${provider} is unavailable`;
  if (status.authenticated === false) return `${provider} is not signed in`;
  // Only Ollama reports an authoritative model list.
  if (provider === 'ollama' && status.models && !status.models.some(name => name === model || name === `${model}:latest`)) {
    return `Model ${model} is not installed in Ollama`;
  }
}
