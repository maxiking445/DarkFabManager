import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('queue lists only tickets that wait for a worker, restarts resume work, conflicts reach the implementer', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-queue-'));
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('./index.ts');
  const { run, row } = await import('./db.ts');
  const { queue, recover } = await import('./engine/index.ts');
  const { syncTargetBranch } = await import('./engine/runner.ts');
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

  run("INSERT INTO projects(name,repo_path) VALUES ('Example',?)", dir);
  run("UPDATE settings SET value=? WHERE key='limits'", JSON.stringify({ clarify: 1, implement: 1, test: 1 }));
  const add = (status: string, flag = '') => Number(run("INSERT INTO tickets(project_id,title,status,flag) VALUES (1,'T',?,?)", status, flag).lastInsertRowid);
  const waiting = add('todo'), second = add('todo'), blocked = add('todo', 'blocked'), clarifying = add('ready_check');
  run("INSERT INTO runs(role,provider,model,snapshot,ticket_id,status) VALUES ('implement','codex','m','{}',?, 'running')", waiting);

  const entries = queue();
  assert.deepEqual(entries.map(e => e.ticket_id).sort(), [second, clarifying].sort(), 'blocked and running tickets are not queued');
  assert.match(entries.find(e => e.ticket_id === second)!.reason, /Waiting for a free implement worker \(1\/1 busy\)/);
  assert.match(entries.find(e => e.ticket_id === clarifying)!.reason, /Next in line/);
  assert.ok(!entries.some(e => e.ticket_id === blocked));

  recover();
  const resumed = row('SELECT status,flag FROM tickets WHERE id=?', waiting)!;
  assert.deepEqual({ status: resumed.status, flag: resumed.flag }, { status: 'todo', flag: '' });

  // Conflict: the implementer finds the markers in its worktree instead of failing.
  const origin = join(dir, 'origin.git'), work = join(dir, 'work');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });
  mkdirSync(origin); git(origin, 'init', '--bare', '-b', 'main');
  execFileSync('git', ['clone', origin, work]); git(work, 'checkout', '-b', 'main');
  writeFileSync(join(work, 'a.txt'), 'base\n'); git(work, 'add', '.'); git(work, 'commit', '-m', 'base'); git(work, 'push', '-u', 'origin', 'main');
  git(work, 'checkout', '-b', 'feature'); writeFileSync(join(work, 'a.txt'), 'feature\n'); git(work, 'commit', '-am', 'feature');
  git(work, 'checkout', 'main'); writeFileSync(join(work, 'a.txt'), 'main\n'); git(work, 'commit', '-am', 'main'); git(work, 'push');
  git(work, 'checkout', 'feature');
  const prompt = await syncTargetBranch({ id: waiting }, { target_branch: 'main' }, work);
  assert.match(prompt, /MERGE CONFLICT TASK[\s\S]*a\.txt/);
  assert.match(readFileSync(join(work, 'a.txt'), 'utf8'), /<<<<<<</);
  // A second run continues in the same unfinished merge instead of starting over.
  assert.match(await syncTargetBranch({ id: waiting }, { target_branch: 'main' }, work), /a\.txt/);
});

test('merge conflicts are routed to the implementer at most three times, then to a human', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-conflict-'));
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('./index.ts');
  const { run, row, rows } = await import('./db.ts');
  const { routeConflict } = await import('./engine/pull-requests.ts');
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  run("INSERT INTO projects(name,repo_path) VALUES ('Example',?)", dir);
  const id = Number(run("INSERT INTO tickets(project_id,title,status) VALUES (1,'T','test')").lastInsertRowid);
  for (const n of [0, 1, 2]) {
    run('UPDATE tickets SET repair_count=? WHERE id=?', n, id);
    assert.equal(routeConflict(id, 'conflict in a.txt.'), false);
    const r = row('SELECT status,flag FROM tickets WHERE id=?', id)!;
    assert.deepEqual({ status: r.status, flag: r.flag }, { status: 'todo', flag: 'repair' });
  }
  run('UPDATE tickets SET repair_count=3 WHERE id=?', id);
  assert.equal(routeConflict(id, 'conflict in a.txt.'), true);
  const r = row('SELECT status,flag FROM tickets WHERE id=?', id)!;
  assert.deepEqual({ status: r.status, flag: r.flag }, { status: 'draft', flag: 'needs_human' });
  assert.match(String(rows('SELECT body FROM comments WHERE ticket_id=? ORDER BY id DESC', id)[0].body), /gave up after 3 attempts/);
});

test('a quota error pauses the agent, requeues the ticket and the dispatcher skips it until a probe succeeds', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-cooldown-'));
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('./index.ts');
  const { run, row } = await import('./db.ts');
  const { parseResetTime, pauseAgent, pauseReason, clearCooldown, pauseMark, requeueAfterQuota, cooldowns } = await import('./engine/cooldown.ts');
  const { queue } = await import('./engine/index.ts');
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

  const now = new Date('2026-12-15T10:00:00');
  assert.equal(parseResetTime('Usage limit reached. Try again in 2 hours 5 minutes.', now)!.getTime() - now.getTime(), 125 * 60000);
  assert.equal(parseResetTime('rate limited, retry after 30 seconds', now)!.getTime() - now.getTime(), 30000);
  assert.equal(parseResetTime('limit resets at 14:30', now)!.getHours(), 14);
  assert.equal(parseResetTime('something else failed', now), undefined);

  run("INSERT INTO projects(name,repo_path) VALUES ('Example',?)", dir);
  run("UPDATE settings SET value=? WHERE key='limits'", JSON.stringify({ clarify: 1, implement: 2, test: 1 }));
  const ticket = Number(run("INSERT INTO tickets(project_id,title,status,repair_count) VALUES (1,'T','progress',1)").lastInsertRowid);
  const { roleSettings } = await import('./engine/context.ts');
  const { provider, model } = roleSettings(row('SELECT * FROM tickets WHERE id=?', ticket)!, 'implement');
  const runId = Number(run("INSERT INTO runs(role,provider,model,snapshot,ticket_id,status) VALUES ('implement',?,?,'{}',?,'running')", provider, model, ticket).lastInsertRowid);

  requeueAfterQuota(runId, row('SELECT * FROM tickets WHERE id=?', ticket)!, 'implement', 'Usage limit reached. Try again in 20 minutes.');
  const after = row('SELECT status,flag,repair_count FROM tickets WHERE id=?', ticket)!;
  assert.deepEqual({ status: after.status, flag: after.flag, repair: after.repair_count }, { status: 'todo', flag: 'repair', repair: 1 });
  run("UPDATE runs SET status='blocked' WHERE id=?", runId);
  assert.ok(pauseReason(provider, model), 'paused while the limit lasts');
  assert.equal(pauseReason(provider, 'other-model'), undefined, 'other models keep working');
  assert.equal(queue().find(e => e.ticket_id === ticket)!.paused_until, cooldowns()[0].until);

  // Exponential backoff without a reported time, and a single probe after the pause.
  assert.equal(new Date(pauseAgent('codex', 'gpt-y', 'quota exceeded', now).until).getTime() - now.getTime(), 5 * 60000);
  assert.equal(new Date(pauseAgent('codex', 'gpt-y', 'quota exceeded', now).until).getTime() - now.getTime(), 10 * 60000);
  run("UPDATE agent_cooldowns SET until='2000-01-01T00:00:00.000Z' WHERE model=?", model)

  assert.equal(pauseReason(provider, model), undefined, 'a probe is allowed once the pause is over');
  run("INSERT INTO runs(role,provider,model,snapshot,ticket_id,status) VALUES ('implement',?,?,'{}',?,'running')", provider, model, ticket);
  assert.match(pauseReason(provider, model)!.reason, /Checking/, 'only one probe at a time');
  clearCooldown(provider, model, pauseMark());
  assert.equal(pauseReason(provider, model), undefined);
});
