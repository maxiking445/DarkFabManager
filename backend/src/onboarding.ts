// Installation-wide progress of the first-launch setup guide.
import { z } from 'zod';
import { json, parse, row, run } from './db.ts';
import type { components } from '@darkfab/contract/schema';

type Onboarding = components['schemas']['Onboarding'];

export const onboardingSchema = z.strictObject({
  status: z.enum(['pending', 'dismissed', 'completed']).optional(),
  step: z.enum(['provider', 'project', 'team']).optional(),
  skipped: z.array(z.enum(['provider', 'project'])).optional(),
  project_id: z.int().nonnegative().optional()
});

export function onboarding(): Onboarding {
  const saved = row('SELECT status,step,skipped,project_id FROM onboarding WHERE id=1')!;
  return {
    status: saved.status,
    step: saved.step,
    skipped: parse(saved.skipped, []),
    project_id: row('SELECT 1 FROM projects WHERE id=?', saved.project_id) ? saved.project_id : 0
  };
}

export function saveOnboarding(patch: z.output<typeof onboardingSchema>): Onboarding {
  const next = { ...onboarding(), ...patch };
  run('UPDATE onboarding SET status=?,step=?,skipped=?,project_id=? WHERE id=1',
    next.status, next.step, json([...new Set(next.skipped)]), next.project_id);
  return onboarding();
}
