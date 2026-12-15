import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

test('starter pilot names keep profile IDs and survive database reloads', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-seed-'));
  process.env.DATA_DIR = dir;
  process.env.NODE_ENV = 'test';
  const { db } = await import('./db.ts');
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  const expected = [
    'Lee "Apollo" Adama', 'Kara "Starbuck" Thrace', 'Karl "Helo" Agathon',
    'Sharon "Boomer" Valerii', 'Brendan "Hot Dog" Costanza'
  ];
  const profiles = db.prepare('SELECT id,name,role,provider,model,avatar,roles FROM agent_profiles ORDER BY id').all() as any[];
  assert.deepEqual(profiles.map(profile => profile.id), [1, 2, 3, 4, 5]);
  assert.deepEqual(profiles.map(profile => profile.name), expected);
  db.prepare("UPDATE agent_profiles SET model='preserved-model' WHERE id=5").run();

  // Persisted run snapshots intentionally keep their historical display name.
  const oldSnapshot = JSON.stringify({ agent: { name: 'Number Five' } });
  db.prepare("INSERT INTO runs(ticket_id,role,provider,snapshot) VALUES (5,'ux','codex',?)").run(oldSnapshot);
  const updated = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
    "const {db}=await import('./server/db.ts'); console.log(JSON.stringify({agents:db.prepare('SELECT id,name,model FROM agent_profiles ORDER BY id').all(),snapshot:db.prepare('SELECT snapshot FROM runs WHERE ticket_id=5').get().snapshot})); db.close();"],
  { cwd: process.cwd(), env: { ...process.env, DATA_DIR: dir }, encoding: 'utf8' });
  assert.equal(updated.status, 0, updated.stderr);
  const reloaded = JSON.parse(updated.stdout.trim());
  assert.deepEqual(reloaded.agents.map((profile: any) => profile.name), expected);
  assert.equal(reloaded.agents[4].model, 'preserved-model');
  assert.equal(reloaded.snapshot, oldSnapshot);
});
