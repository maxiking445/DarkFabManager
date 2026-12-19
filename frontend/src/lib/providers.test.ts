import test from 'node:test';
import assert from 'node:assert/strict';
import { pauseText, providerStates } from './providers.ts';

const pause = { model: '', until: '2026-12-20T10:00:00.000Z', reason: 'Usage limit', attempts: 1, unverified: false };
const provider = { available: true, authenticated: true, detail: '', models: [], enabled: true };
const labels = (value: Parameters<typeof providerStates>[0]) => providerStates(value).map(state => state.label);

test('provider states are reported independently of the manual switch', () => {
  assert.deepEqual(labels(provider), []);
  assert.deepEqual(labels({ ...provider, enabled: false, paused: [pause] }), ['Disabled', 'Quota paused']);
  assert.deepEqual(labels({ ...provider, authenticated: false }), ['Authentication required']);
  assert.deepEqual(labels({ ...provider, available: false, enabled: false }), ['Disabled', 'Unavailable']);
  assert.deepEqual(labels({ ...provider, paused: [{ ...pause, unverified: true }] }), ['Unverified']);
});

test('a pause shows its reason and retry time', () => {
  const text = pauseText(pause, new Date('2026-12-17T00:00:00Z'));
  assert.match(text, /Default model: quota paused\. Next retry .*2026.*Usage limit/);
  assert.match(pauseText({ ...pause, unverified: true }, new Date('2027-01-01T00:00:00Z')), /unverified\. One eligible job/);
});
