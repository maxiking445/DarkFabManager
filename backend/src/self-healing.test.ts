import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const gitIn = (cwd: string) => (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();

test('local ticket file changes never block updating the managed clone', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-heal-'));
  Object.assign(process.env, { DATA_DIR: join(dir, 'data'), NODE_ENV: 'test' });
  const { managedRepoPath, refreshManagedBase } = await import('./repositories.ts');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const seed = join(dir, 'seed'), remote = join(dir, 'remote.git'), managed = managedRepoPath('owner/demo');
  mkdirSync(join(seed, '.darkfab', 'tickets'), { recursive: true });
  const spec = (root: string, id: number) => join(root, '.darkfab', 'tickets', `DF-${id}.json`);
  const git = gitIn(seed);
  git('init', '-b', 'main');
  writeFileSync(spec(seed, 2), 'two\n'); writeFileSync(spec(seed, 24), 'twenty-four\n');
  git('add', '.'); git('commit', '-m', 'base');
  execFileSync('git', ['clone', '--bare', seed, remote], { stdio: 'pipe' });
  execFileSync('git', ['clone', remote, managed], { stdio: 'pipe' });
  writeFileSync(spec(managed, 2), 'local open ticket\n'); writeFileSync(spec(managed, 24), 'local merged ticket\n');
  // Staged in the clone but never committed there, while the remote adds the same file.
  writeFileSync(spec(managed, 43), 'local staged ticket\n'); gitIn(managed)('add', '-f', spec(managed, 43));
  writeFileSync(spec(seed, 2), 'upstream two\n'); writeFileSync(spec(seed, 24), 'upstream twenty-four\n');
  writeFileSync(spec(seed, 43), 'upstream forty-three\n');
  git('add', '.'); git('commit', '-m', 'change tickets'); git('push', remote, 'main');

  await refreshManagedBase('owner/demo', 'main', managed, file => !file.endsWith('DF-24.json'));
  assert.equal(gitIn(managed)('rev-parse', 'HEAD'), git('rev-parse', 'HEAD'));
  assert.equal(readFileSync(spec(managed, 2), 'utf8'), 'local open ticket\n');
  assert.equal(readFileSync(spec(managed, 24), 'utf8'), 'upstream twenty-four\n');
  assert.equal(readFileSync(spec(managed, 43), 'utf8'), 'local staged ticket\n');
});

test('technical errors get a retry time, real blockades stop for a human', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-retry-'));
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('./index.ts');
  const { run, row } = await import('./db.ts');
  const { failTicket, healStuckTickets, RETRY_LIMIT } = await import('./engine/retry.ts');
  const { needsAttention } = await import('./engine/assignees.ts');
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  run("INSERT INTO projects(name,repo_path) VALUES ('Example',?)", dir);
  const add = (status: string, flag = '', reason = '') =>
    Number(run("INSERT INTO tickets(project_id,title,status,flag,wait_reason) VALUES (1,'T',?,?,?)", status, flag, reason).lastInsertRowid);
  const get = (id: number) => row('SELECT * FROM tickets WHERE id=?', id)!;

  const flaky = add('progress'), now = new Date('2026-01-01T00:00:00Z');
  failTicket(flaky, 'progress', 'failure', 'git merge: boom', now);
  assert.equal(get(flaky).retry_at, '2026-01-01T00:01:00.000Z');
  assert.equal(needsAttention(get(flaky)), false);
  for (let i = 1; i < RETRY_LIMIT; i++) failTicket(flaky, 'progress', 'failure', 'git merge: boom', now);
  assert.equal(get(flaky).retry_count, RETRY_LIMIT);
  failTicket(flaky, 'progress', 'failure', 'git merge: boom', now);
  assert.deepEqual([get(flaky).flag, get(flaky).retry_at, needsAttention(get(flaky))], ['needs_human', '', true]);

  const scope = 'refusing to allow an OAuth App to create or update workflow `.github/workflows/ci.yml` without `workflow` scope';
  const refused = add('progress', 'failure', scope), stuck = add('test', 'environment', 'no network'), orphan = add('progress');
  healStuckTickets(now);
  assert.equal(get(refused).flag, 'needs_human');
  assert.equal(get(stuck).retry_at, now.toISOString());
  assert.equal(get(orphan).status, 'todo');
});

test('clarify decides itself, rejected work returns to Ready Check, the tester resolves conflicts', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-flowrules-'));
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('./index.ts');
  const { run, row, rows, json } = await import('./db.ts');
  const { applyResult, mergeTargetForTest } = await import('./engine/runner.ts');
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

  const work = join(dir, 'work'), git = gitIn(work);
  mkdirSync(work); git('init', '-b', 'main');
  git('config', 'user.name', 't'); git('config', 'user.email', 't@t');
  writeFileSync(join(work, 'a.txt'), 'base\n'); git('add', '.'); git('commit', '-m', 'base');
  git('checkout', '-b', 'feature'); writeFileSync(join(work, 'a.txt'), 'feature\n'); git('commit', '-am', 'feature');
  git('checkout', 'main'); writeFileSync(join(work, 'a.txt'), 'main\n'); git('commit', '-am', 'main');
  git('checkout', 'feature'); git('fetch', '.', 'main');

  run("INSERT INTO projects(name,repo_path) VALUES ('Example',?)", work);
  const project = row('SELECT * FROM projects ORDER BY id DESC')!;
  const id = Number(run("INSERT INTO tickets(project_id,title,status) VALUES (?,'T','ready_check')", project.id).lastInsertRowid);
  const get = () => row('SELECT * FROM tickets WHERE id=?', id)!;
  const runId = Number(run("INSERT INTO runs(role,provider,model,snapshot,ticket_id,status) VALUES ('test','ollama','m',?,?,'running')", json({ role: 'test' }), id).lastInsertRowid);
  const result = (outcome: 'pass' | 'fail', extra = {}) => ({ outcome, summary: 'summary', evidence: [], questions: [], conflicts: [], ...extra });

  await applyResult(get(), project, 'clarify', result('pass', { evidence: ['Use main'], questions: ['Which branch?'] }), runId, work);
  assert.equal(get().status, 'todo');
  assert.match(row('SELECT body FROM comments WHERE ticket_id=? ORDER BY id DESC', id)!.body, /Use main/);

  for (let round = 1; round <= 3; round++) {
    await applyResult(get(), project, 'test', result('fail'), runId, work);
    assert.deepEqual([get().status, get().flag, get().repair_count], ['ready_check', '', round]);
  }
  await applyResult(get(), project, 'test', result('fail'), runId, work);
  assert.deepEqual([get().status, get().flag], ['draft', 'needs_human']);

  let turn = 0;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ message: turn++
    ? { content: JSON.stringify(result('pass')) }
    : { content: '', tool_calls: [{ function: { name: 'write_file', arguments: { path: 'a.txt', content: 'main and feature\n' } } }] } }));
  const record = row('SELECT * FROM runs WHERE id=?', runId)!;
  assert.equal(await mergeTargetForTest(get(), { target_branch: 'main' }, work, record, new AbortController().signal), true);
  assert.equal(readFileSync(join(work, 'a.txt'), 'utf8'), 'main and feature\n');
  assert.equal(git('status', '--porcelain', '--untracked-files=no'), '');
  assert.equal(git('merge-base', 'HEAD', 'main'), git('rev-parse', 'main'));
  assert.equal(rows('SELECT * FROM comments WHERE ticket_id=? AND body LIKE ?', id, '%The tester resolves them%').length, 1);
});
