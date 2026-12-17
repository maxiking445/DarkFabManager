import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('only reliable assertion evidence yields a failed verification', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-verification-'));
  process.env.DATA_DIR = dir;
  const { db } = await import('./db.ts');
  const { structuredChecks } = await import('./engine/verification.ts');
  try {
    const check = async (testCommand: string, http: object[] = []) => {
      const result = await structuredChecks({ id: 0, check_config: JSON.stringify({ testCommand, http }) }, { definition: '{}' }, dir, 0, '', '');
      return [result.outcome, result.blocked?.category];
    };
    assert.deepEqual(await check('true'), ['pass', undefined]);
    for (const report of ['# fail 1', 'Tests:       1 failed, 3 passed', '  2 failing', '== 1 failed, 2 passed in 0.10s ==', '--- FAIL: TestAdd', 'AssertionError: 1 != 2'])
      assert.deepEqual(await check(`echo '${report}'; exit 1`), ['fail', undefined], report);
    // Setup and infrastructure problems prove nothing about the code.
    assert.deepEqual(await check('exit 1'), ['blocked', 'failure']);
    assert.deepEqual(await check("echo 'npm error Missing script: test'; exit 1"), ['blocked', 'failure']);
    assert.deepEqual(await check("echo '# fail 1'; echo 'connect ECONNREFUSED 127.0.0.1:5432'; exit 1"), ['blocked', 'environment']);
    // A blocked check outweighs a failed one.
    assert.deepEqual(await check("echo '# fail 1'; exit 1", [{ url: 'http://127.0.0.1:0' }]), ['blocked', 'environment']);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});
