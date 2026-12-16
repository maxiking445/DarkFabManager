import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('clarification detects conflicts with completed tickets, blocks implementation and records overrides append-only', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-spec-'));
  const oldPath = process.env.PATH;
  // Stand-in agent: reports a conflict only if the completed ticket's criterion actually reached its prompt.
  writeFileSync(join(dir, 'codex'), `#!/usr/bin/env node
let input='';process.stdin.on('data',x=>input+=x);process.stdin.on('end',()=>{const seen=/Related tickets \\(all statuses\\):.*"status":"done".*Button is blue/.test(input);const result={outcome:'pass',summary:'reviewed',evidence:[],questions:[],conflicts:[],related:seen?[1]:[],specConflicts:seen?['DF-1 requires a blue button: keep it (A) or override (B)?']:[]};process.stdout.write(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(result)}})+'\\n')});
`);
  chmodSync(join(dir, 'codex'), 0o755);
  process.env.PATH = `${dir}:${oldPath}`;
  Object.assign(process.env, { DATA_DIR: join(dir, 'data'), NODE_ENV: 'test' });
  const { app } = await import('./app.ts');
  const { db, row, rows, run } = await import('./db.ts');
  const { effective, prompt } = await import('./engine/context.ts');
  const { applyResult, perform } = await import('./engine/runner.ts');
  const { overrideConfirmed } = await import('./engine/specification.ts');
  t.after(async () => { process.env.PATH = oldPath; await app.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
  run("UPDATE settings SET value='true' WHERE key='paused'");
  run("INSERT INTO projects(name,repo_path) VALUES ('Example',?)", dir);
  run("INSERT INTO tickets(project_id,title,status,acceptance,desired_behavior) VALUES (1,'Old','done','Button is blue','Blue button')");
  run("INSERT INTO tickets(project_id,title,status) VALUES (1,'New','ready_check')");
  const ticket = () => row('SELECT * FROM tickets WHERE id=2')!;
  const project = row('SELECT * FROM projects WHERE id=1')!;
  const call = (method: 'GET' | 'POST', url: string, payload?: object) => app.inject({ method, url, payload });
  const base = { evidence: [], questions: [], conflicts: [] };

  // The clarification snapshot includes the completed ticket.
  const snapshot = effective(ticket(), 'clarify') as any;
  assert.equal(snapshot.relatedTickets[0].id, 1);
  assert.equal(snapshot.relatedTickets[0].status, 'done');
  assert.match(prompt(snapshot), /Related tickets \(all statuses\)/);
  assert.match(prompt(snapshot), /SPECIFICATION CONSISTENCY/);

  // The worker chain itself: run -> agent process -> conflict gate.
  const runId = Number(run("INSERT INTO runs(ticket_id,role,provider,snapshot,status) VALUES (2,'clarify','codex',?,'running')", JSON.stringify(snapshot)).lastInsertRowid);
  await perform(runId);
  assert.equal(row('SELECT flag FROM tickets WHERE id=2')!.flag, 'needs_human');
  assert.equal(rows('SELECT * FROM spec_conflicts').length, 1);
  for (const table of ['spec_conflicts', 'events', 'runs', 'comments', 'ticket_links']) run(`DELETE FROM ${table}`);
  run("UPDATE tickets SET status='ready_check',flag='' WHERE id=2");

  const override = { ticket_id: 1, previous: 'Button is blue', new_behavior: 'Button is red', scope: 'header', reason: 'rebrand', unchanged: 'size' };
  run("INSERT INTO runs(ticket_id,role,provider,snapshot,status) VALUES (2,'clarify','codex','{}','running')");
  const clarifyRun = Number(row('SELECT MAX(id) AS id FROM runs')!.id);
  // Unconfirmed override => conflict, ticket stays in Ready Check for a human.
  await applyResult(ticket(), project, 'clarify', { ...base, outcome: 'pass', summary: 'ok', related: [1], overrides: [override] }, clarifyRun, dir);
  let detail = (await call('GET', '/api/tickets/2')).json();
  assert.equal(detail.status, 'ready_check');
  assert.equal(detail.flag, 'needs_human');
  assert.equal(detail.assignee.kind, 'human');
  assert.equal(detail.links[0].id, 1);
  assert.equal(rows('SELECT * FROM dependencies').length, 0);
  assert.equal(rows('SELECT * FROM spec_amendments').length, 0);
  assert.match(detail.comments.at(-1).body, /DF-1/);

  // Blocked for manual and API-driven moves, single and bulk.
  assert.equal((await call('POST', '/api/tickets/2/move', { status: 'todo' })).statusCode, 409);
  const bulk = (await call('POST', '/api/projects/1/tickets/move', { ids: [2], status: 'progress' })).json();
  assert.equal(bulk.failed.length, 1);
  assert.equal(row('SELECT status FROM tickets WHERE id=2')!.status, 'ready_check');

  // Explicit human declaration confirms the override; a clean rerun records the amendment.
  await call('POST', '/api/tickets/2/comments', { body: 'Do not override DF-1; preserve its requirement' });
  assert.equal(row('SELECT flag FROM tickets WHERE id=2')!.flag, '', 'a human reply requeues clarification');
  assert.equal((await call('POST', '/api/tickets/2/move', { status: 'todo' })).statusCode, 409);
  for (const rejected of ['I will not confirm override DF-1', 'Confirm override DF-1? No.', '> Confirm override DF-1', 'Confirm override DF-10']) {
    await call('POST', '/api/tickets/2/comments', { body: rejected });
    assert.equal(overrideConfirmed(2, 1), false, rejected);
  }
  await call('POST', '/api/tickets/2/comments', { body: 'Confirm override DF-1' });
  assert.equal(overrideConfirmed(2, 1), true);
  await call('POST', '/api/tickets/2/comments', { body: 'I revoke the override of DF-1' });
  assert.equal(overrideConfirmed(2, 1), false);

  // A blocked run raises conflicts but records nothing and lifts no gate.
  run('DELETE FROM spec_conflicts');
  await applyResult(ticket(), project, 'clarify', { ...base, outcome: 'blocked', summary: 'unsure', specConflicts: ['DF-1: keep blue (A) or use red (B)?'] }, clarifyRun, dir);
  assert.equal(row('SELECT flag FROM tickets WHERE id=2')!.flag, 'needs_human');
  const blocked = (await call('GET', '/api/tickets/2')).json();
  assert.equal(blocked.assignee.kind, 'human');
  assert.match(blocked.comments.at(-1).body, /keep blue/);
  assert.equal((await call('POST', '/api/tickets/2/move', { status: 'todo' })).statusCode, 409);
  await applyResult(ticket(), project, 'clarify', { ...base, outcome: 'blocked', summary: 'spawn failed' }, clarifyRun, dir);
  assert.equal(rows('SELECT * FROM spec_conflicts').length, 1);

  await call('POST', '/api/tickets/2/comments', { body: 'Decision:\nConfirm override DF-1' });
  await applyResult(ticket(), project, 'clarify', { ...base, outcome: 'pass', summary: 'ok', related: [1], overrides: [override] }, clarifyRun, dir);
  assert.equal(row('SELECT status FROM tickets WHERE id=2')!.status, 'todo');
  assert.equal(rows('SELECT * FROM spec_conflicts').length, 0);
  const amendments = rows('SELECT * FROM spec_amendments');
  assert.equal(amendments.length, 1);
  const old = row('SELECT * FROM tickets WHERE id=1')!;
  assert.equal(old.status, 'done');
  assert.equal(old.acceptance, 'Button is blue');
  assert.match((await call('GET', '/api/tickets/1')).json().comments.at(-1).body, /Specification amendment from DF-2/);

  // Reruns are idempotent.
  await applyResult(ticket(), project, 'clarify', { ...base, outcome: 'pass', summary: 'ok', overrides: [override] }, clarifyRun, dir);
  assert.equal(rows('SELECT * FROM spec_amendments').length, 1);
  assert.equal((effective(ticket(), 'clarify') as any).relatedTickets[0].amendments.length, 1);

  // Requirement clashes reported as "conflicts" gate the ticket too.
  run("UPDATE tickets SET status='ready_check',flag='' WHERE id=2");
  await applyResult(ticket(), project, 'clarify', { ...base, outcome: 'pass', summary: 'ok', conflicts: ['DF-1 clash'] }, clarifyRun, dir);
  assert.equal(row('SELECT status FROM tickets WHERE id=2')!.status, 'ready_check');
  assert.equal(row('SELECT flag FROM tickets WHERE id=2')!.flag, 'needs_human');

  // Plain specConflicts also block.
  run("UPDATE tickets SET status='ready_check',flag='' WHERE id=2");
  await applyResult(ticket(), project, 'clarify', { ...base, outcome: 'pass', summary: 'ok', specConflicts: ['DF-1 regression: A or B?'] }, clarifyRun, dir);
  assert.equal(row('SELECT flag FROM tickets WHERE id=2')!.flag, 'needs_human');
  assert.equal((await call('POST', '/api/tickets/2/move', { status: 'todo' })).statusCode, 409);
  assert.equal((await call('POST', '/api/tickets/2/move', { status: 'ready_check' })).statusCode, 200);
});
