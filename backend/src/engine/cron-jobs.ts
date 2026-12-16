import { nextCron } from '@darkfab/contract/cron';

/** Next occurrence of a cron job as stored in `next_run` (ISO, UTC); empty for daily jobs. */
export function nextRun(job: { cron?: string; timezone?: string }, after = new Date()) {
  return job.cron ? nextCron(job.cron, job.timezone || 'UTC', after)?.toISOString() ?? '' : '';
}
