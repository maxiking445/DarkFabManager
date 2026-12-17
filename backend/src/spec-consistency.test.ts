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
  const { overrideConfirmed, proposalCode } = await import('./engine/specification.ts');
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
  assert.match(prompt(snapshot), /Clarification rules[\s\S]*SPECIFICATION CONSISTENCY/);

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
  const code = proposalCode(2, override);
  const confirm = `Confirm override DF-1 [${code}]`;
  // Unconfirmed override => conflict, ticket stays in Ready Check for a human.
  await applyResult(ticket(), project, 'clarify', { ...base, outcome: 'pass', summary: 'ok', related: [1], overrides: [override] }, clarifyRun, dir);
  let detail = (await call('GET', '/api/tickets/2')).json();
  assert.equal(detail.status, 'ready_check');
  assert.equal(detail.flag, 'needs_human');
  assert.equal(detail.assignee.kind, 'human');
  assert.equal(detail.links[0].id, 1);
  assert.equal(rows('SELECT * FROM dependencies').length, 0);
  assert.equal(rows('SELECT * FROM spec_amendments').length, 0);
  assert.ok(detail.comments.at(-1).body.includes(confirm));

  // Blocked for manual and API-driven moves, single and bulk.
  assert.equal((await call('POST', '/api/tickets/2/move', { status: 'todo' })).statusCode, 409);
  const bulk = (await call('POST', '/api/projects/1/tickets/move', { ids: [2], status: 'progress' })).json();
  assert.equal(bulk.failed.length, 1);
  assert.equal(row('SELECT status FROM tickets WHERE id=2')!.status, 'ready_check');

  // Explicit human declaration confirms the override; a clean rerun records the amendment.
  await call('POST', '/api/tickets/2/comments', { body: 'Do not override DF-1; preserve its requirement' });
  assert.equal(row('SELECT flag FROM tickets WHERE id=2')!.flag, '', 'a human reply requeues clarification');
  assert.equal((await call('POST', '/api/tickets/2/move', { status: 'todo' })).statusCode, 409);
  for (const rejected of ['Confirm override DF-1', `I will not ${confirm}`, `${confirm}? No.`, `> ${confirm}`, `Confirm override DF-10 [${code}]`]) {
    await call('POST', '/api/tickets/2/comments', { body: rejected });
    assert.equal(overrideConfirmed(2, 1, code), false, rejected);
  }
  await call('POST', '/api/tickets/2/comments', { body: confirm });
  assert.equal(overrideConfirmed(2, 1, code), true);
  await call('POST', '/api/tickets/2/comments', { body: 'I revoke the override of DF-1' });
  assert.equal(overrideConfirmed(2, 1, code), false);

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

  await call('POST', '/api/tickets/2/comments', { body: `Decision:\n${confirm}` });
  await applyResult(ticket(), project, 'clarify', { ...base, outcome: 'pass', summary: 'ok', related: [1], overrides: [override] }, clarifyRun, dir);
  assert.equal(row('SELECT status FROM tickets WHERE id=2')!.status, 'todo');
  assert.equal(rows('SELECT * FROM spec_conflicts').length, 0);
  const amendments = rows('SELECT * FROM spec_amendments');
  assert.equal(amendments.length, 1);
  const old = row('SELECT * FROM tickets WHERE id=1')!;
  assert.equal(old.status, 'done');
  assert.equal(old.acceptance, 'Button is blue');
  assert.match((await call('GET', '/api/tickets/1')).json().comments.at(-1).body, /Specification amendment from DF-2/);

  // Every role working on the amended ticket sees the amendment next to the untouched original.
  for (const role of ['clarify', 'implement', 'test', 'review'] as const) {
    const snapshot = effective(old, role) as any;
    assert.equal(snapshot.ticket.acceptance, 'Button is blue', role);
    assert.deepEqual(snapshot.ticket.amendments.map((a: any) => a.new_behavior), [override.new_behavior], role);
    assert.match(prompt(snapshot), /Ticket amendments are confirmed specification overrides/, role);
  }

  // Reruns are idempotent.
  await applyResult(ticket(), project, 'clarify', { ...base, outcome: 'pass', summary: 'ok', overrides: [override] }, clarifyRun, dir);
  assert.equal(rows('SELECT * FROM spec_amendments').length, 1);
  assert.equal((effective(ticket(), 'clarify') as any).relatedTickets[0].amendments.length, 1);

  // A confirmation is bound to the proposed change: a different one for the same ticket needs its own.
  run("UPDATE tickets SET status='ready_check',flag='' WHERE id=2");
  const broader = { ...override, new_behavior: 'Delete the button', scope: 'entire app' };
  await applyResult(ticket(), project, 'clarify', { ...base, outcome: 'pass', summary: 'ok', overrides: [broader] }, clarifyRun, dir);
  assert.equal(row('SELECT flag FROM tickets WHERE id=2')!.flag, 'needs_human');
  assert.equal(rows('SELECT * FROM spec_amendments').length, 1);
  assert.equal((await call('POST', '/api/tickets/2/move', { status: 'todo' })).statusCode, 409);

  // A later change of mind withdraws a confirmation, however it is worded, in the same or a later comment.
  const broaderCode = proposalCode(2, broader);
  const confirmBroader = `Confirm override DF-1 [${broaderCode}]`;
  for (const change of ['I changed my mind. Keep the existing requirement for DF-1.', 'Actually, leave the button as it is.']) {
    await call('POST', '/api/tickets/2/comments', { body: confirmBroader });
    assert.equal(overrideConfirmed(2, 1, broaderCode), true);
    await call('POST', '/api/tickets/2/comments', { body: change });
    assert.equal(overrideConfirmed(2, 1, broaderCode), false, change);
    await applyResult(ticket(), project, 'clarify', { ...base, outcome: 'pass', summary: 'ok' }, clarifyRun, dir);
    assert.equal(rows('SELECT * FROM spec_amendments').length, 1, change);
    run("UPDATE tickets SET status='ready_check',flag='' WHERE id=2");
  }
  await call('POST', '/api/tickets/2/comments', { body: `${confirmBroader}\nOn second thought, no.` });
  assert.equal(overrideConfirmed(2, 1, broaderCode), false);
  // So does confirming a different change to the same requirement instead.
  await call('POST', '/api/tickets/2/comments', { body: confirmBroader });
  await call('POST', '/api/tickets/2/comments', { body: confirm });
  assert.equal(overrideConfirmed(2, 1, broaderCode), false);
  assert.equal(overrideConfirmed(2, 1, code), true);

  // A confirmed change the run no longer lists is neither recorded nor dropped silently.
  await call('POST', '/api/tickets/2/comments', { body: confirmBroader });
  await applyResult(ticket(), project, 'clarify', { ...base, outcome: 'pass', summary: 'ok' }, clarifyRun, dir);
  assert.equal(row('SELECT flag FROM tickets WHERE id=2')!.flag, 'needs_human');
  assert.equal(rows('SELECT * FROM spec_amendments').length, 1);
  assert.match((await call('GET', '/api/tickets/2')).json().comments.at(-1).body, /no longer lists/);
  await call('POST', '/api/tickets/2/comments', { body: confirmBroader });
  await applyResult(ticket(), project, 'clarify', { ...base, outcome: 'pass', summary: 'ok', overrides: [broader] }, clarifyRun, dir);
  assert.equal(row('SELECT status FROM tickets WHERE id=2')!.status, 'todo');
  assert.deepEqual(rows('SELECT new_behavior FROM spec_amendments ORDER BY id').map(a => a.new_behavior), ['Button is red', 'Delete the button']);

  // An override lacking any required detail is neither offered for confirmation nor recorded, even if a human confirms it.
  for (const field of ['previous', 'new_behavior', 'scope', 'reason', 'unchanged'] as const) {
    for (const table of ['spec_conflicts', 'ticket_links']) run(`DELETE FROM ${table}`);
    run("UPDATE tickets SET status='ready_check',flag='' WHERE id=2");
    const incomplete = { ...override, new_behavior: 'Button is green', [field]: ' ' };
    await call('POST', '/api/tickets/2/comments', { body: `Confirm override DF-1 [${proposalCode(2, incomplete)}]` });
    await applyResult(ticket(), project, 'clarify', { ...base, outcome: 'pass', summary: 'ok', overrides: [incomplete] }, clarifyRun, dir);
    assert.equal(row('SELECT flag FROM tickets WHERE id=2')!.flag, 'needs_human', field);
    assert.match((await call('GET', '/api/tickets/2')).json().comments.at(-1).body, new RegExp(`incomplete \\(missing: ${field}\\)`));
    assert.equal(rows('SELECT * FROM spec_amendments').length, 2, field);
    assert.equal(rows('SELECT * FROM ticket_links').length, 1, field);
    assert.equal((await call('POST', '/api/tickets/2/move', { status: 'todo' })).statusCode, 409, field);
  }
  // A confirmation also covers the stated reason, and every confirmed change stays in the history: one that differs
  // only in its reason, and a return to an earlier one.
  const rebranded = { ...override, reason: 'accessibility' };
  assert.notEqual(proposalCode(2, override), proposalCode(2, rebranded));
  for (const change of [override, rebranded, override]) {
    run('DELETE FROM spec_conflicts');
    run("UPDATE tickets SET status='ready_check',flag='' WHERE id=2");
    await call('POST', '/api/tickets/2/comments', { body: `Confirm override DF-1 [${proposalCode(2, change)}]` });
    // The second pass repeats the first and must not append anything.
    for (let pass = 0; pass < 2; pass++) await applyResult(ticket(), project, 'clarify', { ...base, outcome: 'pass', summary: 'ok', overrides: [change] }, clarifyRun, dir);
    assert.equal(row('SELECT status FROM tickets WHERE id=2')!.status, 'todo');
  }
  assert.deepEqual(rows('SELECT reason FROM spec_amendments ORDER BY id').map(a => a.reason), ['rebrand', 'rebrand', 'rebrand', 'accessibility', 'rebrand']);

  // Tickets named in a reported conflict are linked even without "related".
  run('DELETE FROM ticket_links');
  run("UPDATE tickets SET status='ready_check',flag='' WHERE id=2");
  await applyResult(ticket(), project, 'clarify', { ...base, outcome: 'blocked', summary: 'unsure', specConflicts: ['DF-1: keep blue (A) or use red (B)?'] }, clarifyRun, dir);
  assert.deepEqual(rows('SELECT ticket_low,ticket_high FROM ticket_links').map(l => [l.ticket_low, l.ticket_high]), [[1, 2]]);
  assert.equal(rows('SELECT * FROM dependencies').length, 0);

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

  // A passing run that answered its own side questions proceeds and lifts the gate with it.
  await applyResult(ticket(), project, 'clarify', { ...base, outcome: 'pass', summary: 'ok', questions: ['Which header?'] }, clarifyRun, dir);
  assert.equal(row('SELECT status FROM tickets WHERE id=2')!.status, 'todo');
  assert.equal(rows('SELECT * FROM spec_conflicts').length, 0);
});
