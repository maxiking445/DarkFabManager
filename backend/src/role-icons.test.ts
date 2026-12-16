import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { roleIconNames } from '@darkfab/contract/role-icons';

test('role icons persist as canonical names, reject free text and keep legacy characters', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'role-icons-'));
  process.env.DATA_DIR = dir;
  process.env.NODE_ENV = 'test';
  const { app } = await import('./index.ts');
  const { db } = await import('./db.ts');
  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const catalog = async () => (await app.inject('/api/state')).json().roleCatalog as { key: string; icon: string }[];
  const icon = async (key: string) => (await catalog()).find(role => role.key === key)?.icon;

  assert.equal(roleIconNames.length, 20);
  assert.equal(new Set(roleIconNames).size, 20);

  const bad = await app.inject({ method: 'POST', url: '/api/roles/catalog', payload: { key: 'bad', name: 'Bad', icon: 'R' } });
  assert.equal(bad.statusCode, 400);
  const prefixed = await app.inject({ method: 'POST', url: '/api/roles/catalog', payload: { key: 'bad', name: 'Bad', icon: 'faUser' } });
  assert.equal(prefixed.statusCode, 400);

  const created = await app.inject({ method: 'POST', url: '/api/roles/catalog', payload: { key: 'sec', name: 'Security', icon: 'shield' } });
  assert.equal(created.statusCode, 200);
  assert.equal(await icon('sec'), 'shield');

  const edited = await app.inject({ method: 'PUT', url: '/api/roles/catalog/sec', payload: { icon: 'lock' } });
  assert.equal(edited.statusCode, 200);
  assert.equal(await icon('sec'), 'lock');
  assert.equal((await app.inject({ method: 'PUT', url: '/api/roles/catalog/sec', payload: { icon: '✦' } })).statusCode, 400);
  assert.equal(await icon('sec'), 'lock');

  // Legacy stored characters are neither deleted nor rewritten by unrelated edits.
  db.prepare("UPDATE role_catalog SET icon='⚒' WHERE key='implement'").run();
  assert.equal(await icon('implement'), '⚒');
  const renamed = await app.inject({ method: 'PUT', url: '/api/roles/catalog/implement', payload: { instructions: 'Build things' } });
  assert.equal(renamed.statusCode, 200);
  assert.equal(await icon('implement'), '⚒');

  const defaulted = await app.inject({ method: 'POST', url: '/api/roles/catalog', payload: { key: 'plain', name: 'Plain' } });
  assert.equal(defaulted.statusCode, 200);
  assert.ok((roleIconNames as readonly string[]).includes((await icon('plain'))!));
});
