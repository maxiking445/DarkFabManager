import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('a saved queue order drives the scheduler; newcomers are appended and stale orders are rejected', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-reorder-'));
  Object.assign(process.env, { DATA_DIR: join(dir, 'data'), PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('./app.ts');
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  const { run, rows, moveTicket } = await import('./db.ts');
  const { dispatchWorkers } = await import('./engine/dispatch.ts');
  const { workerCandidates } = await import('./engine/queue-order.ts');

  run("INSERT INTO projects(name,repo_path) VALUES ('Example',?)", dir);
  run("UPDATE settings SET value='true' WHERE key='paused'");
  const add = (id: number, status: string, approvedAt: string, flag = '') =>
    run('INSERT INTO tickets(id,project_id,title,status,approved_at,flag,role_models) VALUES (?,1,?,?,?,?,?)', id, `T${id}`, status, approvedAt, flag,
      // Lets the dispatcher reserve a run without launching an external agent.
      JSON.stringify({ clarify: { provider: 'unavailable', model: '' } }));
  run("UPDATE agent_profiles SET enabled=0 WHERE role='clarify'");
  add(1, 'ready_check', '2026-01-01'); add(2, 'ready_check', '2026-01-02'); add(3, 'ready_check', '2026-01-03');
  add(4, 'todo', '2026-01-01'); add(5, 'ready_check', '2026-01-01', 'blocked');

  const queue = async () => (await app.inject('/api/queue')).json() as { ticket_id: number; status: string; position: number; version: string }[];
  const group = async (status = 'ready_check') => (await queue()).filter(entry => entry.status === status);
  const ids = async () => (await group()).map(entry => entry.ticket_id);
  const put = (status: string, payload: object) => app.inject({ method: 'PUT', url: `/api/queue/${status}`, payload });

  const [{ version }] = await group();
  assert.deepEqual(await ids(), [1, 2, 3]);
  for (const invalid of [[3, 1], [3, 1, 1], [3, 1, 4], [3, 1, 5], [3, 1, 2, 5]]) {
    assert.equal((await put('ready_check', { ids: invalid, version })).statusCode, 409, `${invalid}`);
  }
  assert.equal((await put('progress', { ids: [], version })).statusCode, 404);
  assert.equal((await put('ready_check', { ids: '1' })).statusCode, 400);
  assert.deepEqual(await ids(), [1, 2, 3]);

  const saved = await put('ready_check', { ids: [3, 1, 2], version });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual((await group()).map(entry => [entry.ticket_id, entry.position]), [[3, 1], [1, 2], [2, 3]]);
  assert.equal((await put('ready_check', { ids: [1, 2, 3], version })).statusCode, 409, 'outdated version');

  // Later arrivals go to the end, even with an older approval time: new, unblocked and returning tickets.
  add(6, 'ready_check', '2025-01-01');
  run("UPDATE tickets SET flag='' WHERE id=5");
  assert.deepEqual(await ids(), [3, 1, 2, 6, 5]);
  moveTicket({ id: 3, status: 'ready_check' }, 'draft', '', () => {});
  moveTicket({ id: 3, status: 'draft' }, 'ready_check', '', () => {});
  assert.deepEqual(await ids(), [1, 2, 6, 5, 3]);
  assert.deepEqual(rows('SELECT ticket_id FROM queue_order WHERE status=? ORDER BY position', 'todo').map(entry => entry.ticket_id), [4]);

  // A specification conflict removes implementation work from both the queue and its reorder set.
  run("INSERT INTO spec_conflicts(ticket_id,detail) VALUES (4,'Unresolved')");
  assert.deepEqual(await group('todo'), []);
  assert.deepEqual(rows('SELECT ticket_id FROM queue_order WHERE status=?', 'todo'), []);
  run('DELETE FROM spec_conflicts WHERE ticket_id=4');
  assert.deepEqual((await group('todo')).map(entry => entry.ticket_id), [4]);

  const current = await group();
  assert.equal((await put('ready_check', { ids: [2, 6, 1, 5, 3], version: current[0].version })).statusCode, 200);
  assert.deepEqual(workerCandidates('ready_check').map(ticket => ticket.id), [2, 6, 1, 5, 3]);
  run(`UPDATE settings SET value='{"clarify":1,"implement":0,"test":0}' WHERE key='limits'`);
  dispatchWorkers();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(rows('SELECT ticket_id FROM runs ORDER BY id').map(entry => entry.ticket_id).slice(0, 1), [2]);
});
