// Settings, profile, setup progress and provider operations, shared by the HTTP routes and the MCP tools.
import { json, rows, run, transaction } from '../db.ts';
import { availability } from '../agents.ts';
import { publish } from '../engine/events.ts';
import { tick } from '../engine/index.ts';
import { refreshQueuedAssignees } from '../engine/assignees.ts';
import { clearCooldown, cooldowns } from '../engine/cooldown.ts';
import { settingsSchema } from '../schemas.ts';
import { listAgents } from '../profiles.ts';
import { jobView, projectView, runView, settings, ticketListView } from '../serializers.ts';
import { saveUserProfile, userProfile, userProfileSchema } from '../user-profile.ts';
import { onboarding, onboardingSchema, saveOnboarding } from '../onboarding.ts';
import { fail } from './errors.ts';
import { isUsageProvider, providerUsage } from './provider-usage.ts';

export { settings as getSettings, userProfile as getProfile };

export const health = () => ({ ok: true });

export function state(selectedRun = 0) {
  return {
    profile: userProfile(),
    onboarding: onboarding(),
    projects: rows('SELECT * FROM projects ORDER BY id DESC').map(projectView),
    tickets: rows('SELECT * FROM tickets ORDER BY id').map(ticketListView),
    settings: settings(),
    roles: rows('SELECT * FROM role_profiles'),
    roleCatalog: rows('SELECT * FROM role_catalog ORDER BY key'),
    agents: listAgents(),
    jobs: rows('SELECT * FROM scheduled_jobs ORDER BY id').map(jobView),
    // The latest 100 runs, every running one (board cards show them) and the run named by ?run=, so a link to an older run can show it.
    runs: rows("SELECT * FROM (SELECT * FROM runs ORDER BY id DESC LIMIT 100) UNION SELECT * FROM runs WHERE status='running' OR id=? ORDER BY id DESC", selectedRun).map(runView)
  };
}

export function updateSettings(input: unknown) {
  const parsed = settingsSchema.safeParse(input);
  if (!parsed.success) fail('Invalid setting');
  for (const [key, value] of Object.entries(parsed.data)) {
    run('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, json(value));
  }
  if (Object.hasOwn(parsed.data, 'autoRetryQuota')) transaction(refreshQueuedAssignees);
  publish('settings', {});
  void tick();
  return { ok: true };
}

export function updateProfile(input: unknown) {
  const parsed = userProfileSchema.safeParse(input);
  if (!parsed.success) fail('Enter a name and choose a supported profile picture up to 256 KB');
  const profile = { name: parsed.data.name, avatar: parsed.data.avatar ?? userProfile()?.avatar ?? '' };
  saveUserProfile(profile);
  publish('profile', {});
  return profile;
}

export function updateOnboarding(input: unknown) {
  const parsed = onboardingSchema.safeParse(input);
  if (!parsed.success) fail('Invalid setup progress');
  const saved = saveOnboarding(parsed.data);
  publish('onboarding', {});
  return saved;
}

export async function providers() {
  const result = await availability();
  for (const { provider, ...pause } of cooldowns()) {
    if (result[provider]) (result[provider].paused ??= []).push(pause);
  }
  return result;
}

export function usage(provider: string, refresh: boolean) {
  if (!isUsageProvider(provider)) fail('Unknown provider', 404);
  return providerUsage(provider, refresh);
}

export function resumeProvider(provider: string, model: string) {
  clearCooldown(provider, model);
  void tick();
  return { ok: true };
}
