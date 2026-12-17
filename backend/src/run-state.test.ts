import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('legacy runs are migrated and new results keep execution state and verdict apart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-run-state-'));
  process.env.DATA_DIR = dir;
  // A database from before the separation: create the current schema, then put old values back.
  const first = await import('./db.ts');
  first.db.exec('ALTER TABLE runs DROP COLUMN verdict; ALTER TABLE runs DROP COLUMN legacy_status');
  const add = (role: string, status: string, result: object) =>
    Number(first.run('INSERT INTO runs(ticket_id,role,provider,snapshot,status,result) VALUES (0,?,?,?,?,?)', role, 'codex', '{}', status, JSON.stringify(result)).lastInsertRowid);
  const ids = [
    add('test', 'pass', { outcome: 'pass' }), add('test', 'fail', { outcome: 'fail', summary: 'red' }),
    add('review', 'fail', { outcome: 'fail' }), add('test', 'fail', { error: 'boom' }),
    add('test', 'blocked', { error: 'login' }), add('implement', 'interrupted', {})
  ];
  first.db.close();
  // @ts-expect-error A query string loads a second instance, which runs the migration like a restart.
  const { db, row } = await import('./db.ts?restart');
  try {
    const stored = (id: number) => { const r = row('SELECT status,verdict,legacy_status FROM runs WHERE id=?', id)!; return [r.status, r.verdict, r.legacy_status]; };
    assert.deepEqual(ids.map(stored), [
      ['complete', 'pass', 'pass'], ['complete', 'test_failed', 'fail'], ['complete', 'review_rejected', 'fail'],
      ['failed', null, 'fail'], ['blocked', null, null], ['failed', null, 'interrupted']
    ]);
    assert.equal(row('SELECT result FROM runs WHERE id=?', ids[3])!.result, '{"error":"boom"}');

    const { executionStatus, errorStatus, verdict } = await import('./engine/run-state.ts');
    const out = (outcome: 'pass' | 'fail' | 'blocked', extra = {}) => ({ outcome, summary: '', evidence: [], questions: [], conflicts: [], ...extra });
    assert.deepEqual([executionStatus(out('fail')), verdict('test', out('fail'))], ['complete', 'test_failed']);
    assert.equal(verdict('review', out('fail')), 'review_rejected');
    assert.equal(verdict('implement', out('fail')), 'repair_requested');
    assert.equal(verdict('test', out('blocked')), null);
    assert.equal(executionStatus(out('blocked')), 'blocked');
    assert.equal(executionStatus(out('blocked', { errorType: 'failure' })), 'failed');
    assert.equal(executionStatus(out('blocked', { errorType: 'auth' })), 'blocked');
    assert.equal(executionStatus(out('blocked', { errorType: 'auth', executionError: true })), 'failed');
    assert.equal(executionStatus(out('blocked', { executionError: true })), 'failed');
    assert.deepEqual(['cancelled', 'quota', 'environment', 'failure'].map(errorStatus), ['cancelled', 'blocked', 'failed', 'failed']);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});
