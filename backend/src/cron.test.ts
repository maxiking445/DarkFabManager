import test from 'node:test';
import assert from 'node:assert/strict';
import { cronError, describeCron, nextCron } from '@darkfab/contract/cron';

const next = (expression: string, after: string, zone = 'Europe/Berlin') => nextCron(expression, zone, new Date(after))!.toISOString();

test('next occurrence follows the job timezone', () => {
  assert.equal(next('*/3 * * * *', '2026-06-10T12:00:00Z'), '2026-06-10T12:03:00.000Z');
  assert.equal(next('0 12 * * 1', '2026-12-16T00:00:00Z'), '2026-12-21T11:00:00.000Z');
  assert.equal(next('0 12 * * mon', '2026-12-21T11:00:00Z'), '2026-12-28T11:00:00.000Z');
  assert.equal(next('0 8 * * *', '2026-06-10T23:00:00Z', 'Asia/Tokyo'), '2026-06-11T23:00:00.000Z');
  assert.equal(next('0 0 29 2 *', '2026-01-01T00:00:00Z', 'UTC'), '2028-02-29T00:00:00.000Z');
  // Restricted day-of-month and day-of-week match either one.
  assert.equal(next('0 0 20 * 5', '2026-12-16T00:00:00Z', 'UTC'), '2026-12-18T00:00:00.000Z');
});

test('DST: fixed times run once, intervals follow real time', () => {
  // 02:30 does not exist on 29 March, so it runs at 03:00.
  assert.equal(next('30 2 * * *', '2026-03-29T00:00:00Z'), '2026-03-29T01:00:00.000Z');
  // 02:30 occurs twice on 25 October, but only the first one counts.
  assert.equal(next('30 2 * * *', '2026-10-25T00:00:00Z'), '2026-10-25T00:30:00.000Z');
  assert.equal(next('30 2 * * *', '2026-10-25T00:30:00Z'), '2026-10-26T01:30:00.000Z');
  assert.equal(next('*/30 * * * *', '2026-10-25T00:30:00Z'), '2026-10-25T01:00:00.000Z');
  assert.equal(next('*/30 * * * *', '2026-03-29T00:30:00Z'), '2026-03-29T01:00:00.000Z');
});

test('invalid expressions are rejected with a reason', () => {
  for (const bad of ['', '* * * *', '* * * * * *', '60 * * * *', '* 24 * * *', '*/0 * * * *', '5-1 * * * *', '1,,2 * * * *', '0 0 30 2 *', '@daily', '* * * foo *'])
    assert.ok(cronError(bad), bad);
  assert.equal(cronError('0,30 9-17/2 1-15 jan-mar mon-fri'), null);
});

test('expressions are described in words', () => {
  const phrases: Record<string, string> = {
    '* * * * *': 'Every minute',
    '*/3 * * * *': 'Every 3 minutes',
    '0 12 * * 1': 'Every Monday at 12:00 (noon)',
    '30 9 * * *': 'Every day at 09:30',
    '0 9 * * 1-5': 'On Monday through Friday at 09:00',
    '0 0 1 * *': 'On day 1 of the month at 00:00 (midnight)',
    '5 * * * *': 'Every hour at minute 05',
    '0 */2 * * *': 'Every 2 hours at minute 00',
    '*/15 9-17 * * 1': 'Every 15 minutes during hour 09 through 17 on Monday',
    '*/7 * * 6 *': 'At minute 0, 7, 14, 21, 28, 35, 42, 49 and 56 of every hour in June'
  };
  for (const [expression, phrase] of Object.entries(phrases)) assert.equal(describeCron(expression), phrase, expression);
});
