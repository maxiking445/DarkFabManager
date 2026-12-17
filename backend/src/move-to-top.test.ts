import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

test('move-to-top promotes a waiting ticket within its project and status, and the order survives a restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-move-top-'));
  Object.assign(process.env, { DATA_DIR: join(dir, 'data'), PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('./app.ts');
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  const { run, moveTicket } = await import('./db.ts');
  const { workerCandidates } = await import('./engine/queue-order.ts');
  const { dispatchWorkers } = await import('./engine/dispatch.ts');
  run("UPDATE settings SET value='true' WHERE key='paused'");
  const project = (name: string) => {
    mkdirSync(join(dir, name), { recursive: true });
    return Number(run('INSERT INTO projects(name,repo_path) VALUES (?,?)', name, join(dir, name)).lastInsertRowid);
  };
  const a = project('a'), b = project('b');
  const add = (id: number, projectId: number, status = 'todo', flag = '', approvedAt = `2026-01-0${id}`) =>
    run('INSERT INTO tickets(id,project_id,title,status,flag,approved_at,role_models) VALUES (?,?,?,?,?,?,?)', id, projectId, `T${id}`, status, flag, approvedAt,
      // Lets the dispatcher reserve a run without launching an external agent.
      JSON.stringify({ implement: { provider: 'unavailable', model: '' } }));
  run("UPDATE agent_profiles SET enabled=0 WHERE role='implement'");
  add(1, a); add(2, b); add(3, a); add(4, a);
  add(5, a, 'draft'); add(6, a, 'todo', 'paused'); add(7, a); add(8, a, 'ready_check', '', '2025-01-01');
  run('INSERT INTO dependencies(ticket_id,depends_on) VALUES (7,5)');

  const order = () => workerCandidates('todo').filter(x => x.queue_position !== null).map(x => x.id);
  const post = (id: number) => app.inject({ method: 'POST', url: `/api/tickets/${id}/move-to-top` });
  const eligible = async (id: number) => (await app.inject(`/api/tickets/${id}`)).json().can_move_to_top;

  assert.deepEqual(order(), [1, 2, 3, 4]);
  assert.equal(await eligible(4), true);
  assert.equal((await post(4)).json().moved, true);
  assert.deepEqual(order(), [4, 2, 1, 3], 'project B keeps its slot, project A keeps its relative order');
  assert.equal((await post(4)).json().moved, false);
  assert.deepEqual(order(), [4, 2, 1, 3]);

  // Draft, paused and dependency-blocked tickets are not eligible.
  for (const id of [5, 6, 7]) {
    assert.equal(await eligible(id), false, `${id}`);
    assert.equal((await post(id)).statusCode, 409, `${id}`);
  }
  assert.equal((await post(999)).statusCode, 404);

  // A ticket entering the status is appended, even with an older approval time.
  moveTicket({ id: 8, status: 'ready_check' }, 'todo', '', () => {});
  assert.deepEqual(order(), [4, 2, 1, 3, 8]);

  // A fresh process on the same data sees the saved order.
  const reloaded = execFileSync(process.execPath, [...process.execArgv, '--input-type=module', '-e',
    `const { workerCandidates } = await import(${JSON.stringify(new URL('./engine/queue-order.ts', import.meta.url).href)});
     console.log(JSON.stringify(workerCandidates('todo').filter(x => x.queue_position !== null).map(x => x.id))); process.exit(0);`], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(reloaded.trim().split('\n').at(-1)!), [4, 2, 1, 3, 8]);

  // The dispatcher picks the promoted ticket first, after which it can no longer be moved.
  run(`UPDATE settings SET value='{"clarify":0,"implement":1,"test":0}' WHERE key='limits'`);
  dispatchWorkers();
  assert.equal(workerCandidates('progress')[0].id, 4);
  assert.equal(await eligible(4), false);
  assert.equal((await post(4)).statusCode, 409);
  await new Promise<void>(resolve => setImmediate(resolve));
});
