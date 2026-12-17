import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('run history filters the whole history and global jobs wait in queue order', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'run-history-'));
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('./index.ts');
  const { run, row, rows } = await import('./db.ts');
  const { tick } = await import('./engine/index.ts');
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  const add = (ticket: number, role: string, source: string | null, status = 'pass') =>
    Number(run("INSERT INTO runs(ticket_id,role,provider,snapshot,status,trigger_source) VALUES (?,?,'codex','{}',?,?)", ticket, role, status, source).lastInsertRowid);
  const list = async (query = '') => (await app.inject('/api/runs' + query)).json();
  const ids = async (query = '') => (await list(query)).runs.map((entry: any) => entry.id);

  const scheduled = add(1, 'implement', 'scheduled'), manual = add(1, 'test', 'manual'), workflow = add(1, 'test', null);
  const active = add(1, 'review', null, 'running');
  const legacyGlobal = add(0, 'implement', null);
  for (let i = 0; i < 105; i++) add(2, 'clarify', null);

  const first = await list();
  assert.equal(first.runs.length, 101, 'the latest 100 and the older running run');
  assert.equal(first.has_more, true);
  assert.deepEqual(first.roles, ['clarify', 'implement', 'review', 'test']);
  assert.equal((await list('?limit=200')).has_more, false);
  assert.deepEqual(await ids('?source=scheduler'), [scheduled]);
  assert.deepEqual(await ids('?source=manual'), [manual]);
  assert.deepEqual(await ids('?role=test'), [workflow, manual]);
  assert.deepEqual(await ids('?source=workflow&role=test'), [workflow]);
  assert.deepEqual(await ids('?source=scheduler&role=test'), []);
  assert.ok(!(await ids('?source=workflow&limit=200')).includes(legacyGlobal));
  assert.ok((await ids('?source=workflow')).includes(active));
  assert.equal((await app.inject('/api/runs?source=other')).statusCode, 400);
  assert.equal((await app.inject(`/api/runs/${manual}`)).json().trigger_source, 'manual');
  run('DELETE FROM runs');

  // Two due global jobs while no worker is free: one queued run per occurrence, started first in, first out.
  run("UPDATE settings SET value='false' WHERE key='paused'");
  run("UPDATE settings SET value=? WHERE key='limits'", JSON.stringify({ clarify: 0, implement: 0, test: 0 }));
  run("UPDATE agent_profiles SET provider='ollama',model='test-model' WHERE id=2");
  for (const title of ['First', 'Second'])
    run("INSERT INTO scheduled_jobs(scope,agent_id,title,instructions,utc_time,last_date) VALUES ('global',2,?,'Inspect','00:00','2020-01-01')", title);
  const prompts: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, options: any) => {
    prompts.push(JSON.parse(options.body).messages[1].content);
    return Response.json({ message: { content: JSON.stringify({ outcome: 'pass', summary: 'Done', evidence: [], questions: [], conflicts: [] }) } });
  });
  await tick();
  await tick();
  const statuses = () => rows('SELECT job_title,status FROM runs ORDER BY id').map(entry => `${entry.job_title}:${entry.status}`);
  assert.deepEqual(statuses(), ['First:queued', 'Second:queued']);
  const queue = async () => (await app.inject('/api/queue')).json();
  const [one, two] = await queue();
  assert.deepEqual([one.title, two.title, one.position, two.position], ['First', 'Second', 1, 2]);

  // The queue can be reordered like any other.
  const reordered = await app.inject({ method: 'PUT', url: '/api/queue/todo', payload: { ids: [two.ticket_id, one.ticket_id], version: one.version } });
  assert.equal(reordered.statusCode, 200);
  assert.deepEqual(reordered.json().map((entry: any) => entry.title), ['Second', 'First']);

  run("UPDATE settings SET value=? WHERE key='limits'", JSON.stringify({ clarify: 0, implement: 1, test: 0 }));
  await tick();
  for (let i = 0; i < 100 && row("SELECT 1 FROM runs WHERE status!='pass'"); i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
    await tick();
  }
  assert.deepEqual(statuses(), ['First:pass', 'Second:pass']);
  assert.deepEqual(prompts.map(prompt => /runner job "(\w+)"/.exec(prompt)![1]), ['Second', 'First']);
  assert.deepEqual(await queue(), []);
});
