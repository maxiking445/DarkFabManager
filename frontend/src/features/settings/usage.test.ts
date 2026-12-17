import test from 'node:test';
import assert from 'node:assert/strict';
import { failedUsage, isStale, USAGE_TTL, type ProviderUsage } from './usage.ts';

const at = Date.parse('2026-12-16T12:00:00Z');
const usage: ProviderUsage = {
  provider: 'codex', status: 'available', stale: false, source: 's', reason: null, updatedAt: new Date(at).toISOString(),
  windows: [{ period: 'weekly', scope: '', usedPercent: 1, remainingPercent: 99, resetsAt: new Date(at + 60_000).toISOString() }]
};

test('a reading turns stale after five minutes or once its window reset', () => {
  assert.equal(isStale(usage, at), false);
  assert.equal(isStale(usage, at + 60_000), true);
  assert.equal(isStale({ ...usage, windows: [] }, at + USAGE_TTL - 1), false);
  assert.equal(isStale({ ...usage, windows: [] }, at + USAGE_TTL), true);
});

test('an unreachable server keeps the previous reading only as stale', () => {
  assert.equal(isStale(failedUsage('codex', usage), at), true);
  assert.equal(failedUsage('codex', null).updatedAt, null);
});
