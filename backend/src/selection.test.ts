import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('automatic assignment follows availability, load and fairness, explicit assignments wait', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-selection-'));
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('./app.ts');
  const { run, row, json } = await import('./db.ts');
  const { assignment } = await import('./engine/context.ts');
  const { recordTurn } = await import('./engine/selection.ts');
  const { monitorProviders, refreshProviderHealth } = await import('./engine/health.ts');
  const { pauseAgent, clearCooldown } = await import('./engine/cooldown.ts');
  const { dispatchWorkers } = await import('./engine/dispatch.ts');
  const { queue } = await import('./engine/index.ts');
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

  run("INSERT INTO projects(name,repo_path) VALUES ('Example',?)", dir);
  run('DELETE FROM agent_profiles');
  const agent = (name: string, provider: string, roles = ['implement'], capabilities = '') => Number(run(
    'INSERT INTO agent_profiles(name,role,provider,model,roles,capabilities) VALUES (?,?,?,?,?,?)',
    name, roles[0], provider, `${provider}-model`, json(roles), capabilities).lastInsertRowid);
  const codex = agent('Codex', 'codex');
  const allstar = agent('Allstar', 'claude', ['clarify', 'implement'], 'ux');
  const id = Number(run("INSERT INTO tickets(project_id,title,status) VALUES (1,'T','todo')").lastInsertRowid);
  const ticket = () => row('SELECT * FROM tickets WHERE id=?', id)!;
  const pick = () => assignment(ticket(), 'implement');

  // Equal load: agents take turns.
  assert.equal(pick().agent!.id, codex);
  recordTurn(codex);
  assert.equal(pick().agent!.id, allstar);
  recordTurn(allstar);
  assert.equal(pick().agent!.id, codex);

  // A busy agent is passed over, even when it is next in turn.
  const busy = Number(run("INSERT INTO runs(ticket_id,role,provider,snapshot,status) VALUES (99,'implement','codex',?,'running')", json({ agent: { id: codex } })).lastInsertRowid);
  assert.equal(pick().agent!.id, allstar);

  // Provider limit, quota cooldown and authentication take an agent out.
  run("INSERT OR REPLACE INTO settings(key,value) VALUES ('providerLimits',?)", json({ codex: 1 }));
  recordTurn(allstar);
  assert.equal(pick().agent!.id, allstar);
  run("DELETE FROM settings WHERE key='providerLimits'");
  // With every eligible agent busy, the ticket waits and says so.
  const other = Number(run("INSERT INTO runs(ticket_id,role,provider,snapshot,status) VALUES (0,'implement','claude',?,'running')", json({ agent_id: allstar })).lastInsertRowid);
  assert.match(pick().reason!, /No eligible implement agent is available \(Codex: busy with another run; Allstar: busy with another run\)/);
  dispatchWorkers();
  assert.match(ticket().wait_reason, /busy with another run/);
  assert.equal(row('SELECT COUNT(*) AS n FROM runs')!.n, 2);

  // An explicitly assigned agent that is busy is not replaced by a free one.
  run('DELETE FROM runs WHERE id=?', other);
  run('UPDATE tickets SET agent_assignments=? WHERE id=?', json({ implement: codex }), id);
  assert.equal(pick().agent!.id, codex);
  assert.match(pick().reason!, /Assigned agent Codex: busy with another run/);
  run("UPDATE tickets SET agent_assignments='{}' WHERE id=?", id);
  run('DELETE FROM runs WHERE id=?', busy);

  // The queue does not promise the same free agent to two tickets.
  run('UPDATE agent_profiles SET enabled=0 WHERE id=?', allstar);
  const second = Number(run("INSERT INTO tickets(project_id,title,status) VALUES (1,'U','todo')").lastInsertRowid);
  const [first, next] = queue();
  assert.match(first.reason, /Next in line/);
  assert.match(next.reason, /Codex: busy with another run/);
  run('DELETE FROM tickets WHERE id=?', second);
  run('UPDATE agent_profiles SET enabled=1 WHERE id=?', allstar);

  pauseAgent('codex', 'codex-model', 'usage limit');
  assert.equal(pick().agent!.id, allstar);
  clearCooldown('codex', 'codex-model');
  assert.equal(pick().agent!.id, codex);
  monitorProviders(async provider => ({ available: true, authenticated: provider !== 'codex', detail: '' }));
  await refreshProviderHealth();
  assert.equal(pick().agent!.id, allstar);
  assert.equal(pick().reason, undefined);

  // Required capabilities narrow the choice.
  run('UPDATE tickets SET required_capabilities=? WHERE id=?', json({ implement: ['ux'] }), id);
  assert.equal(pick().agent!.id, allstar);
  run("UPDATE tickets SET required_capabilities='{}' WHERE id=?", id);

  // An explicit choice is never replaced; the ticket says why it waits.
  run('UPDATE tickets SET agent_assignments=? WHERE id=?', json({ implement: codex }), id);
  assert.equal(pick().agent!.id, codex);
  assert.match(pick().reason!, /Assigned agent Codex: codex is not signed in/);
  dispatchWorkers();
  assert.match(ticket().wait_reason, /Waiting for an agent\. Assigned agent Codex: codex is not signed in/);
  assert.equal(ticket().status, 'todo');
  assert.equal(row('SELECT COUNT(*) AS n FROM runs')!.n, 0);
  assert.match(queue()[0].reason, /not signed in/);
  run('UPDATE agent_profiles SET enabled=0 WHERE id=?', codex);
  assert.match(pick().reason!, /Assigned agent Codex is disabled/);
  run("INSERT INTO ticket_next_agents(ticket_id,role,agent_id) VALUES (?,'implement',999)", id);
  assert.match(pick().reason!, /999 no longer exists/);

  // No eligible agent is free.
  run("UPDATE tickets SET agent_assignments='{}' WHERE id=?", id);
  run('DELETE FROM ticket_next_agents');
  monitorProviders(async () => ({ available: false, detail: '' }));
  await refreshProviderHealth();
  assert.match(pick().reason!, /No eligible implement agent is available \(Allstar: claude is unavailable\)/);
});
