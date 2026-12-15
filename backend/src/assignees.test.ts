import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('profile, manual assignment, notification ownership and historical authorship survive restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-assignee-'));
  Object.assign(process.env, { DATA_DIR: join(dir, 'data'), NODE_ENV: 'test' });
  const { app } = await import('./app.ts');
  const { db, row, run, json } = await import('./db.ts');
  const { effective, roleSettings } = await import('./engine/context.ts');
  const { applyResult, recover } = await import('./engine/runner.ts');
  const { update } = await import('./engine/events.ts');
  const { structuredChecks } = await import('./engine/verification.ts');
  const { classify } = await import('./process.ts');
  t.after(async () => { await app.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
  run("UPDATE settings SET value='true' WHERE key='paused'");
  run("INSERT INTO projects(name,repo_path) VALUES ('Example',?)", dir);
  run("INSERT INTO tickets(project_id,title) VALUES (1,'Example')");

  const call = (method: 'GET' | 'PUT' | 'POST', url: string, payload?: object) => app.inject({ method, url, payload });
  const state = async () => (await call('GET', '/api/state')).json();
  const detail = async () => (await call('GET', '/api/tickets/1')).json();
  const setAssignee = (value: object) => call('PUT', '/api/tickets/1/assignee', value);
  assert.equal((await state()).profile, null);
  assert.equal((await detail()).assignee.kind, 'unassigned');
  assert.equal((await call('POST', '/api/tickets/1/comments', { body: 'Before setup' })).statusCode, 201);
  assert.equal((await call('PUT', '/api/profile', { name: ' ', avatar: '' })).statusCode, 400);
  assert.equal((await call('PUT', '/api/profile', { name: 'Taylor', avatar: 'https://example.invalid/avatar' })).statusCode, 400);
  assert.equal((await call('PUT', '/api/profile', { name: ' Taylor ', avatar: '' })).json().name, 'Taylor');
  assert.equal((await setAssignee({ kind: 'human' })).statusCode, 200);
  assert.equal((await detail()).assignee.kind, 'human');
  assert.equal((await detail()).needs_attention, false);
  assert.equal((await setAssignee({ kind: 'unassigned' })).statusCode, 200);
  assert.equal((await detail()).assignee.kind, 'unassigned');
  assert.equal((await setAssignee({ kind: 'agent', agent_id: 2, role: 'clarify' })).statusCode, 400);

  const specialist = (await call('POST', '/api/agents', { name: 'Avery', provider: 'codex', model: 'review-work', roles: ['clarify'] })).json().id;
  assert.equal((await setAssignee({ kind: 'agent', agent_id: specialist })).statusCode, 200);
  assert.equal((await detail()).status, 'draft');
  assert.equal((await detail()).assignee.agent_id, specialist);
  assert.equal((await call('POST', '/api/tickets/1/approve')).statusCode, 200);
  const ticket = () => row('SELECT * FROM tickets WHERE id=1')!;
  const project = row('SELECT * FROM projects WHERE id=1')!;
  const snapshot = effective(ticket(), 'clarify');
  assert.equal(snapshot.agent?.name, 'Avery');
  assert.equal(roleSettings(ticket(), 'clarify').model, 'review-work');
  run("INSERT INTO runs(ticket_id,role,provider,snapshot,status,started_at) VALUES (1,'clarify','codex',?,'running',CURRENT_TIMESTAMP)", json(snapshot));
  assert.equal((await detail()).assignment_locked, true);
  assert.equal((await setAssignee({ kind: 'unassigned' })).statusCode, 409);

  await applyResult(ticket(), project, 'clarify', {
    outcome: 'blocked', summary: 'Which branch?', questions: ['Choose a target'], conflicts: [], evidence: []
  }, 1, dir);
  run("UPDATE runs SET status='blocked' WHERE id=1");
  assert.equal((await detail()).flag, 'question');
  assert.equal((await state()).tickets[0].needs_attention, true);
  assert.equal((await detail()).assignee.kind, 'human');
  assert.equal((await detail()).comments[1].author, 'Avery (Clarify)');
  assert.equal((await setAssignee({ kind: 'agent', agent_id: 1, role: 'clarify' })).statusCode, 200);
  assert.equal((await detail()).assignee.kind, 'human');
  assert.equal((await detail()).flag, 'question');
  await call('POST', '/api/tickets/1/comments', { body: 'Use main' });
  assert.equal((await detail()).needs_attention, true);
  await call('POST', '/api/tickets/1/approve');
  assert.equal((await detail()).assignee.agent_id, 1);
  assert.equal((await detail()).needs_attention, false);

  update(1, 'progress', classify('Temporary network timeout'), 'Temporary network timeout');
  assert.equal((await detail()).assignee.agent_id, 2);
  assert.equal((await detail()).needs_attention, false);
  await applyResult(ticket(), project, 'implement', {
    outcome: 'blocked', summary: 'Error: spawn codex ENOENT', questions: [], conflicts: [], evidence: []
  }, 1, dir);
  assert.equal((await detail()).flag, 'prerequisite');
  assert.equal((await detail()).assignee.kind, 'human');
  assert.equal((await detail()).needs_attention, true);
  await call('POST', '/api/tickets/1/resume');
  assert.equal((await detail()).assignee.agent_id, 2);
  const unavailableTest = await structuredChecks(
    { ...ticket(), check_config: json({ testCommand: 'darkfab-nonexistent-test-executable' }) }, project, dir, 1, '', ''
  );
  assert.equal(unavailableTest.outcome, 'blocked');
  assert.equal(unavailableTest.blocked?.category, 'prerequisite');
  const transientCheck = await structuredChecks({
    ...ticket(), check_config: json({ http: [{ url: 'http://127.0.0.1:0' }] })
  }, project, dir, 1, '', '');
  assert.equal(transientCheck.outcome, 'blocked');
  assert.equal(transientCheck.blocked?.category, 'environment');
  update(1, 'progress');
  run("INSERT INTO runs(ticket_id,role,provider,snapshot,status) VALUES (1,'implement','codex','{}','running')");
  recover();
  assert.equal((await detail()).assignee.agent_id, 2);
  assert.equal((await detail()).status, 'todo');
  assert.equal((await detail()).needs_attention, false);
  await call('PUT', '/api/settings', { autoRetryQuota: true });
  update(1, 'todo', 'quota', 'Provider will retry');
  assert.equal((await detail()).assignee.agent_id, 2);
  assert.equal((await detail()).needs_attention, false);
  await call('PUT', '/api/settings', { autoRetryQuota: false });
  assert.equal((await detail()).assignee.kind, 'human');
  assert.equal((await detail()).needs_attention, true);
  update(1, 'review');
  assert.equal((await setAssignee({ kind: 'agent', agent_id: 2, role: 'implement' })).statusCode, 200);
  assert.equal((await detail()).assignee.agent_id, 2);
  update(1, 'review', 'approval_needed', 'Approve the provider action');
  assert.equal((await detail()).assignee.kind, 'human');
  await call('POST', '/api/tickets/1/resume');
  assert.equal((await detail()).status, 'review');
  assert.equal((await detail()).flag, '');
  assert.equal((await detail()).assignee.agent_id, 4);
  update(1, 'done');
  assert.equal((await detail()).assignee.agent_id, 4);
  const activity = (await detail()).assignment_activity;
  assert.ok(activity.some((entry: { description: string }) => entry.description.includes('Avery (clarify)')));
  assert.ok(activity.some((entry: { description: string }) => entry.description.includes('Taylor')));

  const avatar = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  await call('PUT', '/api/profile', { name: 'Taylor Chen', avatar });
  run("UPDATE agent_profiles SET name='Renamed' WHERE id=?", specialist);
  run("INSERT INTO tickets(project_id,title,status) VALUES (1,'Completed before upgrade','done')");
  run("INSERT INTO runs(ticket_id,role,provider,snapshot,status,started_at) VALUES (2,'review','codex',?,'pass',CURRENT_TIMESTAMP)",
    json({ agent: { name: row('SELECT name FROM agent_profiles WHERE id=4')!.name } }));
  const restarted = JSON.parse(execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    const {initializeAssignees}=await import(${JSON.stringify(new URL('./engine/assignees.ts', import.meta.url).href)});
    const {app}=await import(${JSON.stringify(new URL('./app.ts', import.meta.url).href)});
    initializeAssignees();
    const state=(await app.inject('/api/state')).json();
    const ticket=(await app.inject('/api/tickets/1')).json();
    const legacy=(await app.inject('/api/tickets/2')).json();
    console.log(JSON.stringify({profile:state.profile,ticket,legacy}));
    await app.close();
  `], { encoding: 'utf8' }));
  assert.deepEqual(restarted.profile, { name: 'Taylor Chen', avatar });
  assert.equal(restarted.ticket.assignee.agent_id, 4);
  assert.equal(restarted.legacy.assignee.agent_id, 4);
  assert.deepEqual(restarted.ticket.assignment_activity, activity);
  assert.deepEqual(restarted.ticket.comments.map((comment: { author: string }) => comment.author), ['User', 'Avery (Clarify)', 'User']);

  run('UPDATE agent_profiles SET enabled=0');
  run("INSERT INTO tickets(project_id,title) VALUES (1,'Role-only fallback')");
  const fallback = async () => (await call('GET', '/api/tickets/3')).json();
  update(3, 'todo');
  assert.deepEqual((await fallback()).assignee, { kind: 'unassigned', agent_id: null, role: 'implement' });
  run("UPDATE settings SET value='true' WHERE key='autoRetryQuota'");
  update(3, 'todo', 'quota', 'Provider will retry');
  assert.equal((await fallback()).needs_attention, false);
  update(3, 'draft', 'conflict', 'Decision required');
  assert.equal((await fallback()).assignee.kind, 'human');
  assert.equal((await fallback()).needs_attention, true);
});
