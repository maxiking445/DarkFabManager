// Display helpers for the scheduler table. All dates are shown in the job's timezone.
import type { ScheduledJob } from '../services/types.ts';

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
export function nextOccurrence(job: Pick<ScheduledJob, 'utc_time' | 'timezone' | 'last_date'>, now = new Date()) {
  const timeZone = job.timezone || 'UTC';
  const today = formatInZone(now, timeZone).slice(0, 10);
  let wall = Date.parse(`${today}T${job.utc_time}:00Z`);
  if (job.last_date === today) wall += DAY;
  while (!exists(wall, timeZone)) wall += MINUTE;
  return wallText(wall);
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
