// Display helpers for the scheduler table. All dates are shown in the job's timezone.
import { cronError, describeCron, nextCron } from '@darkfab/contract/cron';
import type { ScheduledJob } from '../services/types.ts';

type Timing = Pick<ScheduledJob, 'utc_time' | 'timezone' | 'last_date' | 'cron' | 'next_run'>;

/** `YYYY-MM-DD HH:mm` of an instant in a timezone. */
export function formatInZone(instant: Date, timeZone: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(instant).map(part => [part.type, part.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

/** Formats a database timestamp (UTC, `YYYY-MM-DD HH:MM:SS`). */
export function formatStarted(startedAt: string, timeZone: string) {
  return formatInZone(new Date(startedAt.replace(' ', 'T') + 'Z'), timeZone || 'UTC');
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const wallText = (wall: number) => new Date(wall).toISOString().slice(0, 16).replace('T', ' ');

/** Whether a wall-clock time exists in the zone (it does not inside a DST gap). */
function exists(wall: number, timeZone: string) {
  return [-DAY, DAY].some(shift => {
    const probe = wall + shift;
    const offset = Date.parse(formatInZone(new Date(probe), timeZone).replace(' ', 'T') + 'Z') - probe;
    return formatInZone(new Date(wall - offset), timeZone) === wallText(wall);
  });
}

/**
 * Next daily occurrence, following the scheduler: a job runs once per local date, at the first
 * local time at or after `utc_time` (which, despite its name, is in the job's timezone).
 * A job that is due today but has not run yet keeps today's time.
 */
export function nextOccurrence(job: Timing, now = new Date()) {
  const timeZone = job.timezone || 'UTC';
  if (job.cron) {
    // The server's next_run is authoritative; an unsaved draft has none yet.
    const next = job.next_run ? new Date(job.next_run) : nextCron(job.cron, timeZone, now);
    return next ? formatInZone(next, timeZone) : '';
  }
  const today = formatInZone(now, timeZone).slice(0, 10);
  let wall = Date.parse(`${today}T${job.utc_time}:00Z`);
  if (job.last_date === today) wall += DAY;
  while (!exists(wall, timeZone)) wall += MINUTE;
  return wallText(wall);
}

export const describeSchedule = (job: Timing) =>
  job.cron ? describeCron(job.cron) : `Every day at ${job.utc_time}`;

/** First instant showing this `YYYY-MM-DD HH:mm` in the zone. */
function wallInstant(wall: string, timeZone: string) {
  const utc = Date.parse(wall.replace(' ', 'T') + 'Z');
  const candidates = [-DAY, DAY].map(shift => new Date(utc - (Date.parse(formatInZone(new Date(utc + shift), timeZone).replace(' ', 'T') + 'Z') - utc - shift)));
  return candidates.filter(c => formatInZone(c, timeZone) === wall).sort((a, b) => a.getTime() - b.getTime())[0];
}

/** UTC offset at the next run, so that repeated clock times around DST stay unambiguous. */
export function zoneOffset(job: Timing, now = new Date()) {
  const timeZone = job.timezone || 'UTC';
  const next = job.cron
    ? job.next_run ? new Date(job.next_run) : nextCron(job.cron, timeZone, now)
    : wallInstant(nextOccurrence(job, now), timeZone);
  const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' }).formatToParts(next ?? now)
    .find(part => part.type === 'timeZoneName')!.value;
  return name === 'GMT' ? 'UTC+00:00' : name.replace('GMT', 'UTC');
}

/** The expression offered when switching a daily job to cron. */
export function dailyCron(time: string) {
  const [hour, minute] = time.split(':').map(Number);
  return Number.isInteger(hour) && Number.isInteger(minute) ? `${minute} ${hour} * * *` : '0 3 * * *';
}

/** What the editor shows for an unsaved schedule: a readable preview or the reason it is invalid. */
export function previewSchedule(draft: Timing, mode: 'daily' | 'cron', now = new Date()) {
  const failed = (error: string) => ({ error, description: '', next: '', offset: '' });
  try { new Intl.DateTimeFormat('en-US', { timeZone: draft.timezone || 'UTC' }); }
  catch { return failed('Unknown timezone'); }
  if (mode === 'daily' && !draft.utc_time) return failed('Choose a time');
  const reason = mode === 'cron' ? cronError(draft.cron ?? '') : null;
  if (reason) return failed(`Invalid cron expression: ${reason}`);
  const job = { ...draft, cron: mode === 'cron' ? draft.cron : '', next_run: '' };
  return { error: '', description: describeSchedule(job), next: nextOccurrence(job, now), offset: zoneOffset(job, now) };
}

const STATUS_LABELS: Record<string, string> = {
  pass: 'Passed', fail: 'Failed', failed: 'Failed', blocked: 'Blocked', cancelled: 'Cancelled',
  running: 'Running', queued: 'Queued', interrupted: 'Interrupted'
};

/** Badge class and label of a run. Generic completed statuses are described by their outcome. */
export function runOutcome(run: { status: string; outcome?: string | null }) {
  const key = (run.status === 'completed' || run.status === 'done') && run.outcome ? run.outcome : run.status;
  return { key, label: STATUS_LABELS[key] ?? key.charAt(0).toUpperCase() + key.slice(1).replaceAll('_', ' ') };
}
