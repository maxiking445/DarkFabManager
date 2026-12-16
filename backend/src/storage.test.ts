import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const script = join(dirname(fileURLToPath(import.meta.url)), '../../scripts/import-data.sh');

test('offline import preserves uncheckpointed SQLite data, ticket files and a usable linked worktree', t => {
  const root = mkdtempSync(join(tmpdir(), 'darkfab-import-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const legacy = join(root, 'legacy');
  // Both containers see this path as /data even though their backing stores differ.
  const volume = join(root, 'data');
  mkdirSync(volume);
  const args = [script, legacy, volume];
  assert.notEqual(spawnSync('sh', args).status, 0);
  const repo = join(volume, 'repos/owner/example');
  const worktree = join(volume, 'worktrees/ticket-1');
  const git = (cwd:string, ...commands:string[]) =>
    execFileSync('git', commands, {cwd, stdio:'pipe'}).toString().trim();
  mkdirSync(repo, {recursive:true});
  git(repo, 'init', '-b', 'main');
  git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    'commit', '--allow-empty', '-m', 'Initial');
  git(repo, 'worktree', 'add', '-b', 'ticket-1', worktree);

  const files = ['repos/owner/example/.darkfab/tickets/DF-1.json', 'ticket-state/DF-1.json',
    'worktrees/ticket-1/uncommitted.txt', 'home/.codex/config.toml'];
  for (const file of files) {
    mkdirSync(join(volume, file, '..'), {recursive:true});
    writeFileSync(join(volume, file), file);
  }
  // Capture an offline snapshot with a committed transaction still in the WAL.
  const db = new DatabaseSync(join(volume, 'manager.sqlite'));
  try {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE projects(repo_path TEXT)');
    db.prepare('INSERT INTO projects VALUES (?)').run(repo);
    cpSync(volume, legacy, {recursive:true});
  } finally {
    db.close();
  }
  rmSync(volume, {recursive:true});
  mkdirSync(volume);
  execFileSync('sh', args);
  assert.deepEqual(readFileSync(join(volume, 'manager.sqlite-wal')),
    readFileSync(join(legacy, 'manager.sqlite-wal')));
  const copy = new DatabaseSync(join(volume, 'manager.sqlite'));
  try {
    assert.equal(copy.prepare('SELECT repo_path FROM projects').get()?.repo_path, repo);
  } finally {
    copy.close();
  }
  assert.equal(git(worktree, 'rev-parse', '--git-common-dir'), join(repo, '.git'));
  assert.equal(git(worktree, 'status', '--porcelain'), '?? uncommitted.txt');
  for (const file of files) {
    for (const dir of [legacy, volume]) assert.equal(readFileSync(join(dir,file),'utf8'),file);
  }
  writeFileSync(join(volume, files[0]), 'updated');
  assert.match(spawnSync('sh', args).stderr.toString(), /Refusing/);
  assert.equal(readFileSync(join(volume, files[0]),'utf8'), 'updated');
});

test('a failed import leaves the startup marker and refuses a retry into the same volume', t => {
  const root = mkdtempSync(join(tmpdir(), 'darkfab-import-failure-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const legacy = join(root, 'legacy');
  const volume = join(root, 'volume');
  const bin = join(root, 'bin');
  for (const dir of [legacy, volume, bin]) mkdirSync(dir);
  writeFileSync(join(legacy, 'manager.sqlite'), 'legacy data');
  writeFileSync(join(bin, 'cp'), '#!/bin/sh\ntouch "$3/partial"\nexit 1\n', {mode:0o755});

  const args = [script, legacy, volume];
  assert.equal(spawnSync('sh', args, {env:{...process.env,PATH:`${bin}:${process.env.PATH}`}}).status, 1);
  assert.deepEqual(readdirSync(volume), ['.darkfab-import-in-progress']);
  assert.deepEqual(readdirSync(join(volume, '.darkfab-import-in-progress')), ['partial']);
  assert.match(spawnSync('sh', args).stderr.toString(), /Refusing/);
  assert.equal(readFileSync(join(legacy, 'manager.sqlite'), 'utf8'), 'legacy data');
});
