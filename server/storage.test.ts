import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

test('offline import preserves projects, ticket files, state and Git metadata without overwriting', t => {
  const root = mkdtempSync(join(tmpdir(), 'darkfab-import-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const legacy = join(root, 'legacy');
  const volume = join(root, 'volume');
  mkdirSync(volume);
  const args = ['scripts/import-data.sh', legacy, volume];
  assert.notEqual(spawnSync('sh', args).status, 0);
  const files = ['repos/example/.darkfab/tickets/DF-1.json', 'ticket-state/1.json',
    'worktrees/ticket-1/.git', 'repos/example/.git/worktrees/ticket-1/gitdir', 'home/.codex/config.toml'];
  for (const file of files) {
    mkdirSync(join(legacy, file, '..'), {recursive:true});
    writeFileSync(join(legacy, file), file);
  }
  const db = new DatabaseSync(join(legacy, 'manager.sqlite'));
  db.exec("CREATE TABLE projects(name TEXT); INSERT INTO projects VALUES ('example')");
  db.close();
  execFileSync('sh', args);
  const copy = new DatabaseSync(join(volume, 'manager.sqlite'));
  assert.equal(copy.prepare('SELECT name FROM projects').get()?.name, 'example');
  copy.close();
  for (const file of files) {
    for (const dir of [legacy, volume]) assert.equal(readFileSync(join(dir,file),'utf8'),file);
  }
  writeFileSync(join(volume, files[0]), 'updated');
  assert.match(spawnSync('sh', args).stderr.toString(), /Refusing/);
  assert.equal(readFileSync(join(volume, files[0]),'utf8'), 'updated');
});
