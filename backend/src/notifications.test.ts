import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('notifications are derived per ticket, ranked by severity and clear when resolved', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-notify-'));
  Object.assign(process.env, { DATA_DIR: join(dir, 'data'), NODE_ENV: 'test' });
  const { app } = await import('./app.ts');
  const { db, run } = await import('./db.ts');
  const { update } = await import('./engine/events.ts');
  const { pauseAgent, clearCooldown } = await import('./engine/cooldown.ts');
  t.after(async () => { await app.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
  run("UPDATE settings SET value='true' WHERE key='paused'");
  run("INSERT INTO projects(name,repo_path) VALUES ('Alpha',?),('Beta',?)", dir, dir);
  run("INSERT INTO tickets(project_id,title) VALUES (1,'One'),(2,'Two'),(1,'Three')");
  const get = async () => (await app.inject({ method: 'GET', url: '/api/state' })).json().notifications;

  assert.deepEqual(await get(), { count: 0, severity: 'none', items: [] });

  update(1, 'draft', 'question', 'Which database?');
  let n = await get();
  assert.equal(n.count, 1);
  assert.equal(n.severity, 'yellow');
  assert.equal(n.items[0].project_name, 'Alpha');
  assert.equal(n.items[0].link, '#/ticket/1?project=1');

  // Automatic work and intentional pauses never notify.
  update(2, 'todo', 'repair');
  update(3, 'todo', 'dependency');
  assert.equal((await get()).count, 1);

  // A failure on the same ticket stays one item, red wins and every reason is listed.
  run("INSERT INTO runs(ticket_id,role,provider,status,snapshot,result) VALUES (1,'implement','codex','failed','{}',?)", JSON.stringify({ error: 'boom' }));
  update(1, 'draft', 'failure', 'Run failed');
  n = await get();
  assert.equal(n.count, 1);
  assert.equal(n.severity, 'red');
  assert.deepEqual(n.items[0].reasons, ['Agent run failed', 'Run failed', 'boom']);
  assert.equal(n.items[0].run_id, 1);

  update(2, 'todo', 'paused');
  assert.equal((await get()).count, 1);

  // Ticketless failed run: one item, persisted resolution, never returns after reload.
  run("INSERT INTO runs(ticket_id,role,provider,status,snapshot,result,job_id,job_title) VALUES (0,'implement','codex','blocked','{}',?,7,'Nightly')", JSON.stringify({ error: 'no network' }));
  n = await get();
  assert.equal(n.count, 2);
  const failed = n.items.find((i: any) => i.kind === 'run');
  assert.equal(failed.link, `#/runs/${failed.run_id}`);
  await app.inject({ method: 'POST', url: `/api/notifications/runs/${failed.run_id}/resolve` });
  assert.equal((await get()).count, 1);

  // Provider pause is yellow and links to provider settings; clearing it removes it.
  pauseAgent('codex', 'm', 'rate limit, try again in 5 minutes');
  n = await get();
  assert.equal(n.count, 2);
  assert.equal(n.items.find((i: any) => i.kind === 'provider').link, '#/settings/providers');
  clearCooldown('codex', 'm');

  // Clearing the flag resolves the ticket notification; viewing never does.
  update(1, 'todo', '');
  assert.deepEqual(await get(), { count: 0, severity: 'none', items: [] });
});
