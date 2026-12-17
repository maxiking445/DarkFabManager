import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { clearUsage, parseClaudeUsage, parseCodexUsage, providerUsage, USAGE_TTL } from './services/provider-usage.ts';

const bin = mkdtempSync(join(tmpdir(), 'darkfab-usage-'));
const path = process.env.PATH;
process.env.PATH = bin + delimiter + path;
after(() => { process.env.PATH = path; rmSync(bin, { recursive: true, force: true }); });

function fakeClaude(output: unknown) {
  writeFileSync(join(bin, 'claude'), `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(JSON.stringify(output))});\n`);
  chmodSync(join(bin, 'claude'), 0o755);
}

const TEXT = `You are currently using your subscription to power your Claude Code usage

Current session: 90% used · 1h 23m of 5h · resets Dec 16, 10:50pm (UTC)
Current week (all models): 16% used · day 2 of 7 · resets Dec 22, 6pm (UTC)
Current week (Opus): 0% used

What's contributing to your usage?
  73%  Run fewer sessions at once`;
const answer = { is_error: false, num_turns: 0, result: TEXT };
const now = new Date('2026-12-16T21:00:00Z');

test('Claude usage keeps only weekly windows and never guesses a reset time', () => {
  assert.deepEqual(parseClaudeUsage(TEXT, now), [
    { period: 'weekly', scope: 'all models', usedPercent: 16, remainingPercent: 84, resetsAt: '2026-12-22T18:00:00.000Z' },
    { period: 'weekly', scope: 'Opus', usedPercent: 0, remainingPercent: 100, resetsAt: null }
  ]);
  assert.equal(parseClaudeUsage('Current week: 5% used · resets Jan 2, 9:30am (UTC)', now)[0].resetsAt, '2027-01-02T09:30:00.000Z');
  assert.equal(parseClaudeUsage('Current week: 5% used · resets Jan 2, 9am (Europe/Berlin)', now)[0].resetsAt, null);
  assert.deepEqual(parseClaudeUsage('Total cost: $1.20\nTotal tokens: 5000', now), []);
});

test('Codex usage keeps only daily and weekly windows', () => {
  const windows = parseCodexUsage({ rateLimits: {
    primary: { usedPercent: 54, windowDurationMins: 300, resetsAt: 1797462360 },
    secondary: { usedPercent: 30, windowDurationMins: 10080, resetsAt: 1797962998 }
  } });
  assert.deepEqual(windows, [{ period: 'weekly', scope: '', usedPercent: 30, remainingPercent: 70, resetsAt: new Date(1797962998000).toISOString() }]);
  assert.equal(parseCodexUsage({ rateLimits: { primary: { usedPercent: 101, windowDurationMins: 1440 } } })[0].remainingPercent, 0);
  assert.deepEqual(parseCodexUsage({ rateLimits: { primary: { usedPercent: 4 } } }), []);
});

test('readings are cached for five minutes and a failed query marks the old one stale', async () => {
  let time = now.getTime();
  const clock = () => new Date(time);
  clearUsage('claude');
  fakeClaude(answer);
  const first = await providerUsage('claude', false, clock);
  assert.equal(first.status, 'available');
  assert.equal(first.stale, false);
  assert.equal(first.updatedAt, now.toISOString());

  fakeClaude({ is_error: true, num_turns: 0, result: 'secret-token leaked' });
  time += USAGE_TTL - 1;
  assert.deepEqual(await providerUsage('claude', false, clock), first);

  const forced = await providerUsage('claude', true, clock);
  assert.equal(forced.status, 'unavailable');
  assert.equal(forced.stale, true);
  assert.equal(forced.updatedAt, first.updatedAt);
  assert.deepEqual(forced.windows, first.windows);
  assert.doesNotMatch(JSON.stringify(forced), /secret-token/);
  // After a failure the cached reading is not served as current again.
  assert.equal((await providerUsage('claude', false, clock)).status, 'unavailable');

  // Text written by a model (num_turns > 0) is never read as quota.
  clearUsage('claude');
  fakeClaude({ ...answer, num_turns: 1 });
  assert.deepEqual((await providerUsage('claude', false, clock)).windows, []);

  // An account without plan limits drops the old reading.
  fakeClaude(answer);
  await providerUsage('claude', false, clock);
  fakeClaude({ ...answer, result: 'Total cost: $0.00' });
  const none = await providerUsage('claude', true, clock);
  assert.equal(none.status, 'unavailable');
  assert.equal(none.updatedAt, null);
});

test('providers without an official source are unavailable', async () => {
  for (const provider of ['ollama', 'github']) {
    const usage = await providerUsage(provider);
    assert.equal(usage.status, 'unavailable');
    assert.deepEqual(usage.windows, []);
    assert.match(usage.reason!, /no official/);
  }
});
