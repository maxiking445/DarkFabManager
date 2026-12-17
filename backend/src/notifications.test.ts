import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir = '';
test('notifications are derived per ticket, ranked by severity and clear when resolved', async t => {
  dir = mkdtempSync(join(tmpdir(), 'darkfab-notify-'));
  Object.assign(process.env, { DATA_DIR: join(dir, 'data'), NODE_ENV: 'test' });
  const { app } = await import('./app.ts');
  const { db, run } = await import('./db.ts');
  const { update } = await import('./engine/events.ts');
  const { pauseAgent, clearCooldown } = await import('./engine/cooldown.ts');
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

test('old failures do not revive, retries keep failures, unrelated providers still notify', async () => {
  const { run, db } = await import('./db.ts');
  const { app } = await import('./app.ts');
  const { update } = await import('./engine/events.ts');
  const { notifications } = await import('./engine/notifications.ts');
  run("INSERT INTO projects(name,repo_path) VALUES ('A','/tmp')");
  run("INSERT INTO tickets(id,project_id,title) VALUES (10,1,'Fresh')");
  run("INSERT INTO runs(ticket_id,role,provider,status,snapshot,result) VALUES (10,'implement','codex','failed','{}','{}')");
  update(10, 'draft', 'question', 'Q?');
  assert.equal(notifications().find(i => i.ticket_id === 10)!.severity, 'yellow');
  update(10, 'draft', 'blocked', 'stuck');
  assert.equal(notifications().find(i => i.ticket_id === 10)!.severity, 'red');
  run("INSERT INTO runs(ticket_id,role,provider,status,snapshot,result) VALUES (10,'implement','codex','running','{}','{}')");
  assert.equal(notifications().find(i => i.ticket_id === 10)!.severity, 'red');
  // Explicitly resolved failure (flag cleared) must not return when an unrelated blocker is set later.
  update(10, 'draft', '');
  assert.equal(notifications().find(i => i.ticket_id === 10), undefined);
  update(10, 'draft', 'blocked', 'other');
  assert.equal(notifications().find(i => i.ticket_id === 10)!.severity, 'yellow');
  for (let i = 0; i < 60; i++) run("INSERT INTO runs(ticket_id,role,provider,status,snapshot,result,job_id) VALUES (0,'implement','codex','failed','{}','{}',?)", 100 + i);
  assert.equal(notifications().filter(i => i.kind === 'run').length, 60);
  run("INSERT INTO tickets(id,project_id,title) VALUES (30,1,'Blocked run')");
  run("INSERT INTO runs(ticket_id,role,provider,status,snapshot,result) VALUES (30,'implement','codex','blocked','{}',?)", JSON.stringify({ error: 'tool crashed' }));
  update(30, 'progress', 'blocked', 'stuck');
  const item = notifications().find(i => i.ticket_id === 30)!;
  assert.equal(item.severity, 'red');
  assert.ok(item.reasons.includes('tool crashed'));
  // Structured blocked outcomes carry errorType and summary instead of error.
  const blockedOutcome = (id: number, result: object, flag: string) => {
    run("INSERT INTO tickets(id,project_id,title) VALUES (?,1,'Structured')", id);
    run("INSERT INTO runs(ticket_id,role,provider,status,snapshot,result) VALUES (?,'implement','codex','blocked','{}',?)", id, JSON.stringify(result));
    update(id, 'progress', flag, 'stuck');
    return notifications().find(i => i.ticket_id === id)!;
  };
  for (const [id, errorType, flag] of [[40, 'failure', 'blocked'], [41, 'environment', 'needs_human'], [42, 'prerequisite', 'prerequisite'], [43, 'approval_needed', 'approval_needed']] as const) {
    const structured = blockedOutcome(id, { outcome: 'blocked', errorType, summary: 'Execution crashed' }, flag);
    assert.equal(structured.severity, 'red', errorType);
    assert.ok(structured.reasons.includes('Execution crashed'));
  }
  // A blocker the agent reports without a technical error stays yellow.
  assert.equal(blockedOutcome(44, { outcome: 'blocked', summary: 'Waiting for access' }, 'blocked').severity, 'yellow');

  // A failure stays red, with its error, when the flag changes to a question and while a retry runs.
  const item50 = () => notifications().find(i => i.ticket_id === 50);
  const fail50 = () => {
    run("INSERT INTO runs(ticket_id,role,provider,status,snapshot,result) VALUES (50,'implement','codex','failed','{}',?)", JSON.stringify({ error: 'boom' }));
    update(50, 'progress', 'failure', 'Run failed');
  };
  run("INSERT INTO tickets(id,project_id,title) VALUES (50,1,'Persistent')");
  fail50();
  update(50, 'progress', 'question', 'Which one?');
  assert.equal(item50()!.severity, 'red');
  for (const reason of ['Open question', 'Which one?', 'boom']) assert.ok(item50()!.reasons.includes(reason), reason);
  assert.equal((await app.inject({ method: 'POST', url: '/api/tickets/50/resume' })).statusCode, 200);
  assert.equal(item50()!.severity, 'red');
  assert.ok(item50()!.reasons.includes('boom'));
  // Automatic bookkeeping is not a resolution.
  update(50, 'todo', 'dependency', 'Waiting for dependencies');
  update(50, 'todo', '');
  assert.equal(item50()!.severity, 'red');
  // Successful recovery resolves it for good.
  const retry = run("INSERT INTO runs(ticket_id,role,provider,status,snapshot,result) VALUES (50,'implement','codex','running','{}','{}')").lastInsertRowid;
  assert.equal(item50()!.severity, 'red');
  // The open failure is written to the ticket state file, which a restart reloads; recovery removes it there too.
  const stored = () => JSON.parse(readFileSync(join(dir, 'data', 'ticket-state', 'DF-50.json'), 'utf8')).failure;
  assert.match(stored(), /boom/);
  run("UPDATE runs SET status='pass' WHERE id=?", Number(retry));
  assert.equal(stored(), '');
  assert.equal(item50(), undefined);
  update(50, 'progress', 'blocked', 'other');
  assert.equal(item50()!.severity, 'yellow');
  // So do an explicit resolution and finishing the ticket.
  fail50();
  update(50, 'progress', 'question', 'Again?');
  update(50, 'progress', '');
  assert.equal(item50(), undefined);
  fail50();
  update(50, 'progress', 'question', 'Again?');
  update(50, 'done');
  assert.equal(item50(), undefined);
  // A global run stopped by a quota is one yellow provider issue, gone once the pause is cleared.
  run('UPDATE runs SET resolved_at=CURRENT_TIMESTAMP WHERE ticket_id=0');
  run('DELETE FROM agent_cooldowns');
  const { pauseAgent, clearCooldown } = await import('./engine/cooldown.ts');
  const others = notifications().length;
  for (const result of [{ errorType: 'quota', summary: 'Limit hit' }, { errorType: 'failure', summary: '429 rate limit' }, { error: 'usage limit reached' }]) {
    run(`INSERT INTO runs(ticket_id,role,provider,model,status,snapshot,result,job_id,ended_at)
      VALUES (0,'implement','claude','opus','blocked',?,?,500,'2026-01-02 03:04:05')`, JSON.stringify({ agent: { name: 'Nightly agent' } }), JSON.stringify(result));
    pauseAgent('claude', 'opus', 'rate limit');
    assert.equal(notifications().length, others + 1);
    assert.deepEqual(notifications().filter(i => i.kind !== 'ticket').map(i => [i.kind, i.severity, i.agent, i.created_at]),
      [['provider', 'yellow', 'Nightly agent', '2026-01-02 03:04:05']]);
    clearCooldown('claude', 'opus');
    assert.equal(notifications().length, others);
  }
  // A ticket run that hit a quota does not turn a later blocker into a failure.
  run("INSERT INTO tickets(id,project_id,title) VALUES (60,1,'Quota then blocker')");
  run("INSERT INTO runs(ticket_id,role,provider,status,snapshot,result) VALUES (60,'implement','codex','blocked','{}',?)", JSON.stringify({ error: '429 rate limit' }));
  update(60, 'progress', 'blocked', 'other');
  assert.equal(notifications().find(i => i.ticket_id === 60)!.severity, 'yellow');
  // A quota-flagged ticket only covers the pause of its own provider and model.
  run("INSERT INTO tickets(id,project_id,title) VALUES (61,1,'Quota ticket')");
  run("INSERT INTO runs(ticket_id,role,provider,model,status,snapshot,result) VALUES (61,'test','claude','','blocked','{}',?)", JSON.stringify({ errorType: 'quota' }));
  update(61, 'test', 'quota', 'rate limit');
  pauseAgent('claude', '', 'rate limit');
  pauseAgent('claude', 'opus', 'rate limit');
  assert.deepEqual(notifications().filter(i => i.kind === 'provider').map(i => i.id), ['provider:claude:opus']);
  await app.close(); db.close(); rmSync(dir, { recursive: true, force: true });
});
