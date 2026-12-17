import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
    for (const report of ['AssertionError: 1 != 2', 'AssertionError [ERR_ASSERTION]: 1 == 2', 'expect(received).toBe(expected)', 'assertion `left == right` failed', 'Failure/Error: expect(sum).to eq(2)', 'Assert.Equal() Failure', '--- FAIL: TestAdd', 'Tests run: 3, Failures: 1', 'FAILED (failures=1)', 'not ok 1 should be equal\n  ---\n    expected: 1\n    actual: 2\n  ...'])
      assert.deepEqual(await check(`cat <<'REPORT'\n${report}\nREPORT\nexit 1`), ['fail', undefined], report);
    // A failure count alone also covers thrown setup errors.
    for (const report of ['# fail 1', 'ℹ fail 1', 'Tests:       1 failed, 3 passed', '  2 failing', '== 1 failed, 2 passed in 0.10s =='])
      assert.deepEqual(await check(`echo '${report}'; exit 1`), ['blocked', 'failure'], report);
    // Real node:test output, so that runner changes are noticed.
    const nodeTest = async (source: string, reporter: string) => {
      writeFileSync(join(dir, 'sample.test.mjs'), `import test from 'node:test';\nimport assert from 'node:assert';\n${source}`);
      // NODE_TEST_CONTEXT of this test process would change the nested runner's output.
      return check(`env -u NODE_TEST_CONTEXT '${process.execPath}' --test --test-reporter=${reporter} sample.test.mjs`);
    };
    for (const reporter of ['spec', 'tap']) {
      assert.deepEqual(await nodeTest("test('adds', () => assert.equal(1, 2));", reporter), ['fail', undefined], reporter);
      assert.deepEqual(await nodeTest("throw new Error('database initialization failed');", reporter), ['blocked', 'failure'], reporter);
      assert.deepEqual(await nodeTest("assert.ok(false, 'database initialization failed');", reporter), ['blocked', 'failure'], reporter);
    }
    // Setup and infrastructure problems prove nothing about the code.
    assert.deepEqual(await check('exit 1'), ['blocked', 'failure']);
    assert.deepEqual(await check("echo 'npm error Missing script: test'; exit 1"), ['blocked', 'failure']);
    assert.deepEqual(await check("echo 'AssertionError'; echo 'connect ECONNREFUSED 127.0.0.1:5432'; exit 1"), ['blocked', 'environment']);
    assert.deepEqual(await check("echo 'not ok 1 - setup failed'; exit 1"), ['blocked', 'failure']);
    assert.deepEqual(await check(`echo '"before all" hook'; echo 'AssertionError'; exit 1`), ['blocked', 'environment']);
    assert.deepEqual(await check("echo 'failureType: hookFailed'; echo 'AssertionError'; exit 1"), ['blocked', 'environment']);
    // A crash is no test result, even after a runner summary.
    for (const code of [126, 134, 137, 139])
      assert.deepEqual(await check(`echo 'AssertionError'; exit ${code}`), ['blocked', 'failure'], String(code));
    // A blocked check outweighs a failed one.
    assert.deepEqual(await check("echo 'AssertionError'; exit 1", [{ url: 'http://127.0.0.1:0' }]), ['blocked', 'environment']);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});
