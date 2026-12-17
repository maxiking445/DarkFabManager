import assert from 'node:assert/strict';
import test from 'node:test';
import { formatStarted, nextOccurrence, previewSchedule, runOutcome } from './schedule.ts';

const job = (utc_time: string, timezone = 'Europe/Berlin', last_date = '') => ({ utc_time, timezone, last_date });

test('next occurrence is today until the job has run, then tomorrow', () => {
  const now = new Date('2026-06-10T12:00:00Z');
  assert.equal(nextOccurrence(job('18:00'), now), '2026-06-10 18:00');
  assert.equal(nextOccurrence(job('09:00'), now), '2026-06-10 09:00');
  assert.equal(nextOccurrence(job('09:00', 'Europe/Berlin', '2026-06-10'), now), '2026-06-11 09:00');
});

test('next occurrence uses the date of the job timezone', () => {
  assert.equal(nextOccurrence(job('08:00', 'Asia/Tokyo'), new Date('2026-06-10T23:00:00Z')), '2026-06-11 08:00');
});

test('a time skipped by DST moves to the first existing minute', () => {
  assert.equal(nextOccurrence(job('02:30'), new Date('2026-03-29T00:00:00Z')), '2026-03-29 03:00');
  assert.equal(nextOccurrence(job('02:30'), new Date('2026-10-25T00:00:00Z')), '2026-10-25 02:30');
});

test('start times are converted from UTC to the job timezone', () => {
  assert.equal(formatStarted('2026-01-31 23:30:00', 'Europe/Berlin'), '2026-02-01 00:30');
});

test('run statuses are humanized', () => {
  assert.equal(runOutcome({ status: 'complete', verdict: 'pass' }).label, 'Complete');
  assert.equal(runOutcome({ status: 'complete', verdict: 'test_failed' }).label, 'Test failed');
  assert.equal(runOutcome({ status: 'complete', verdict: 'review_rejected' }).label, 'Review rejected');
  assert.equal(runOutcome({ status: 'complete', verdict: 'repair_requested' }).label, 'Repair requested');
  assert.equal(runOutcome({ status: 'failed' }).label, 'Failed');
  assert.equal(runOutcome({ status: 'running' }).label, 'Running');
});

test('cron previews show a phrase, the next run and the offset, or the error', () => {
  const now = new Date('2026-12-16T00:00:00Z');
  const draft = { ...job('03:00'), cron: '0 12 * * 1' };
  assert.deepEqual(previewSchedule(draft, 'cron', now), { error: '', description: 'Every Monday at 12:00 (noon)', next: '2026-12-21 12:00', offset: 'UTC+01:00' });
  assert.match(previewSchedule({ ...draft, cron: 'nope' }, 'cron', now).error, /Invalid cron expression/);
  assert.equal(previewSchedule({ ...draft, timezone: 'Europe/Nowhere' }, 'cron', now).error, 'Unknown timezone');
  assert.equal(previewSchedule(draft, 'daily', now).description, 'Every day at 03:00');
  assert.equal(nextOccurrence({ ...draft, next_run: '2026-12-28T11:00:00.000Z' }, now), '2026-12-28 12:00');
});
