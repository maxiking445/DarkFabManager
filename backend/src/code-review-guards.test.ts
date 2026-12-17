import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

test('Code Review waits for a reviewer agent and the tester may only change tests', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-review-guards-'));
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('./index.ts');
  const { run, row } = await import('./db.ts');
  const { queue } = await import('./engine/index.ts');
  const { dispatchWorkers } = await import('./engine/dispatch.ts');
  const { nonTestChanges, discardForbiddenChanges } = await import('./engine/runner.ts');
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

  run("INSERT INTO projects(name,repo_path) VALUES ('Example',?)", dir);
  const id = Number(run("INSERT INTO tickets(project_id,title,status,approved_revision,revision) VALUES (1,'T','review',1,1)").lastInsertRowid);
  run("DELETE FROM agent_profiles");
  assert.equal(queue().find(e => e.ticket_id === id)?.reason, 'Waiting for an available reviewer agent');
  dispatchWorkers();
  assert.equal(row("SELECT COUNT(*) AS n FROM runs WHERE ticket_id=?", id)!.n, 0, 'no review run is reserved without a reviewer');

  const cwd = join(dir, 'wt'); mkdirSync(cwd);
  const git = (...a: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a]);
  git('init', '-q'); git('commit', '-q', '--allow-empty', '-m', 'x');
  const since = String(git('rev-parse', 'HEAD')).trim();
  mkdirSync(join(cwd, 'src')); writeFileSync(join(cwd, 'src', 'a.test.ts'), ''); writeFileSync(join(cwd, 'src', 'a.ts'), ''); mkdirSync(join(cwd, '.darkfab')); writeFileSync(join(cwd, '.darkfab', 'project.json'), '{}');
  assert.deepEqual(await nonTestChanges(cwd, since), ['.darkfab/project.json', 'src/a.ts']);
  git('add', '-A'); git('commit', '-q', '-m', 'y');
  assert.deepEqual(await nonTestChanges(cwd, since), ['.darkfab/project.json', 'src/a.ts'], 'committed production changes are detected too');

  // Forbidden changes are removed whether committed, unstaged or untracked; tests survive.
  writeFileSync(join(cwd, 'src', 'a.ts'), 'base'); git('add', '-A'); git('commit', '-q', '-m', 'base');
  const base = String(git('rev-parse', 'HEAD')).trim();
  writeFileSync(join(cwd, 'src', 'committed.ts'), ''); git('add', '-A'); git('commit', '-q', '-m', 'z');
  writeFileSync(join(cwd, 'src', 'a.ts'), 'changed');
  writeFileSync(join(cwd, 'src', 'new file.ts'), '');
  writeFileSync(join(cwd, 'src', 'b.test.ts'), 'kept');
  assert.deepEqual(await discardForbiddenChanges('test', cwd, base), ['src/a.ts', 'src/committed.ts', 'src/new file.ts']);
  assert.equal(readFileSync(join(cwd, 'src', 'a.ts'), 'utf8'), 'base');
  assert.equal(existsSync(join(cwd, 'src', 'committed.ts')), false);
  assert.equal(existsSync(join(cwd, 'src', 'new file.ts')), false);
  assert.equal(readFileSync(join(cwd, 'src', 'b.test.ts'), 'utf8'), 'kept');
  assert.equal(String(git('rev-parse', 'HEAD')).trim(), base);
  // A reviewer may change nothing at all.
  assert.deepEqual(await discardForbiddenChanges('review', cwd, base), ['src/b.test.ts']);
  assert.equal(String(git('status', '--porcelain')), '');

  // A test directory is not enough, and existing tests may be neither edited nor deleted.
  writeFileSync(join(cwd, 'src', 'old.test.ts'), 'strict'); writeFileSync(join(cwd, 'src', 'gone.test.ts'), 'strict');
  git('add', '-A'); git('commit', '-q', '-m', 'existing tests');
  const tested = String(git('rev-parse', 'HEAD')).trim();
  mkdirSync(join(cwd, 'tests')); writeFileSync(join(cwd, 'tests', 'config.json'), '{}');
  mkdirSync(join(cwd, 'test')); writeFileSync(join(cwd, 'test', 'production.ts'), '');
  writeFileSync(join(cwd, 'src', 'old.test.ts'), 'weakened'); rmSync(join(cwd, 'src', 'gone.test.ts'));
  writeFileSync(join(cwd, '.gitignore'), 'hidden.ts\n'); writeFileSync(join(cwd, 'src', 'hidden.ts'), '');
  writeFileSync(join(cwd, 'tests', 'added.test.ts'), '');
  assert.deepEqual(await discardForbiddenChanges('test', cwd, tested),
    ['.gitignore', 'src/gone.test.ts', 'src/hidden.ts', 'src/old.test.ts', 'test/production.ts', 'tests/config.json']);
  assert.equal(readFileSync(join(cwd, 'src', 'old.test.ts'), 'utf8'), 'strict');
  assert.equal(readFileSync(join(cwd, 'src', 'gone.test.ts'), 'utf8'), 'strict');
  assert.equal(existsSync(join(cwd, 'src', 'hidden.ts')), false);
  assert.equal(existsSync(join(cwd, 'tests', 'added.test.ts')), true);
  rmSync(join(cwd, 'tests', 'added.test.ts'));
});
