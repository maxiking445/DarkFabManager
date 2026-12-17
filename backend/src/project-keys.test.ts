import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import test from 'node:test';

test('project keys are derived, unique, renamable and keep old keys as aliases', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-keys-'));
  Object.assign(process.env, { DATA_DIR: join(dir, 'data'), PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('./index.ts');
  const { run } = await import('./db.ts');
  const { deriveKey, generateKey } = await import('./project-keys.ts');
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

  assert.equal(deriveKey('Billing'), 'BILLI');
  assert.equal(deriveKey('Dark Fab Manager'), 'DFM');
  assert.equal(deriveKey('X'), 'XP');
  assert.equal(deriveKey('1234 ✓'), 'PR');
  assert.equal(deriveKey('Éclair'), 'ECLAI');
  assert.equal(generateKey('Billing', new Set(['BILLI'])), 'BILLA');
  assert.equal(generateKey('Billing', new Set(['BILLI', 'BILLA'])), 'BILLB');
  assert.equal(generateKey('Ab', new Set(['AB'])), 'ABA');

  // A project created before keys existed gets DF (the oldest one) and generated keys for the rest.
  run("INSERT INTO projects(id,name,repo_path) VALUES (1,'DarkFab',?), (2,'Dark Falcon',?)", dir, dir);
  const state = async () => (await app.inject('/api/state')).json();
  const keys = Object.fromEntries((await state()).projects.map((p: any) => [p.id, p.key]));
  assert.equal(keys[1], 'DF');
  assert.match(keys[2], /^[A-Z]{2,5}$/);
  assert.notEqual(keys[2], 'DF');

  const repo = join(dir, 'repo');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo });
  const create = (payload: object) => app.inject({ method: 'POST', url: '/api/projects', payload: { repo_path: repo, ...payload } });
  const created = await create({ name: 'DarkFab' });
  assert.equal(created.statusCode, 201, created.body);
  const createdKey = (await state()).projects.find((p: any) => p.id === created.json().id).key;
  assert.match(createdKey, /^[A-Z]{2,5}$/);
  assert.ok(![ 'DF', keys[2] ].includes(createdKey));

  assert.equal((await create({ name: 'Other', key: 'df' })).statusCode, 409, 'duplicate manual key');
  assert.equal((await create({ name: 'Other', key: 'D' })).statusCode, 409, 'invalid manual key');
  const manual = await create({ name: 'Other', key: 'ot' });
  assert.equal(manual.statusCode, 201);

  const update = (id: number, payload: object) => app.inject({ method: 'PUT', url: `/api/projects/${id}`, payload: { repo_path: repo, ...payload } });
  assert.equal((await update(1, { name: 'DarkFab', key: 'OT' })).statusCode, 409);
  assert.equal((await update(1, { name: 'Renamed', key: 'OT' })).statusCode, 409);
  assert.equal((await state()).projects.find((p: any) => p.id === 1).name, 'DarkFab', 'rejected key change saves nothing');
  assert.equal((await update(1, { name: 'DarkFab', key: 'a1' })).statusCode, 400);
  assert.equal((await update(1, { name: 'DarkFab', key: 'dfm' })).statusCode, 200);
  let project = (await state()).projects.find((p: any) => p.id === 1);
  assert.equal(project.key, 'DFM');
  assert.deepEqual(project.key_aliases, ['DF']);

  // The old key is reserved: no other project can take it, and an unchanged key is not an error.
  assert.equal((await update(2, { name: 'Dark Falcon', key: 'DF' })).statusCode, 409);
  assert.equal((await update(1, { name: 'DarkFab', key: 'DFM' })).statusCode, 200);
  assert.equal((await update(1, { name: 'DarkFab' })).statusCode, 200);
  assert.equal((await create({ name: 'Another', key: 'DF' })).statusCode, 409);

  // The owner may reclaim an old key; the key it leaves becomes an alias.
  assert.equal((await update(1, { name: 'DarkFab', key: 'DF' })).statusCode, 200);
  project = (await state()).projects.find((p: any) => p.id === 1);
  assert.equal(project.key, 'DF');
  assert.deepEqual(project.key_aliases, ['DFM']);
});
