import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('move-to-top puts a waiting ticket first in its project status queue and persists it', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-move-top-'));
  Object.assign(process.env, { DATA_DIR: join(dir, 'data'), PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('./app.ts');
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  const { run, rows } = await import('./db.ts');
  const { workerCandidates } = await import('./engine/dispatch.ts');
  const repo = join(dir, 'p');
  mkdirSync(repo, { recursive: true });
  const a = Number(run('INSERT INTO projects(name,repo_path) VALUES (?,?)', 'A', repo).lastInsertRowid);
  const b = Number(run('INSERT INTO projects(name,repo_path) VALUES (?,?)', 'B', join(dir, 'q')).lastInsertRowid);
  mkdirSync(join(dir, 'q'), { recursive: true });
  const mk = (project: number, title: string, status = 'todo', flag = '') => Number(run(
    "INSERT INTO tickets(project_id,title,status,flag,approved_at) VALUES (?,?,?,?,'2026-01-01 00:00:00')", project, title, status, flag).lastInsertRowid);
  const [t1, t2, t3] = [mk(a, '1'), mk(a, '2'), mk(a, '3')];
  const other = mk(b, 'other');
  const draft = mk(a, 'draft', 'draft');
  const blocked = mk(a, 'blocked', 'todo', 'paused');
  const order = () => workerCandidates('todo').filter(x => x.project_id === a && x.id !== blocked).map(x => x.id);
  const post = (id: number) => app.inject({ method: 'POST', url: `/api/tickets/${id}/move-to-top` });

  assert.deepEqual(order(), [t1, t2, t3]);
  assert.equal((await post(t3)).statusCode, 200);
  assert.deepEqual(order(), [t3, t1, t2]);
  assert.equal((await post(t2)).json().moved, true);
  assert.deepEqual(order(), [t2, t3, t1]);
  // Already first: idempotent no-op.
  assert.equal((await post(t2)).json().moved, false);
  assert.deepEqual(order(), [t2, t3, t1]);
  // Other projects are untouched.
  assert.equal(rows('SELECT queue_order FROM tickets WHERE id=?', other)[0].queue_order, null);
  // Persisted to the ticket state file.
  assert.equal(JSON.parse(readFileSync(join(dir, 'data', 'ticket-state', `DF-${t2}.json`), 'utf8')).queue_order, -2);
  // Ineligible tickets are rejected.
  assert.equal((await post(draft)).statusCode, 409);
  assert.equal((await post(blocked)).statusCode, 409);
  run("INSERT INTO runs(role,provider,model,snapshot,ticket_id,status) VALUES ('implement','x','','{}',?,'running')", t1);
  assert.equal((await post(t1)).statusCode, 409);
  assert.equal((await post(99999)).statusCode, 404);
  // Changing status drops the explicit position (joins the end of the next queue).
  const { update } = await import('./engine/events.ts');
  update(t2, 'test');
  assert.equal(rows('SELECT queue_order FROM tickets WHERE id=?', t2)[0].queue_order, null);
});
