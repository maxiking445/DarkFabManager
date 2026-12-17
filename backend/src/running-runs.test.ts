import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('GET /state includes running runs that are older than the latest 100', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'running-runs-'));
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('./index.ts');
  const { run } = await import('./db.ts');
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const add = (status: string) => Number(run("INSERT INTO runs(ticket_id,role,provider,snapshot,status) VALUES (0,'implement','codex','{}',?)", status).lastInsertRowid);
  const running = add('running');
  const finished = add('pass');
  for (let i = 0; i < 100; i++) add('pass');

  const ids = (await app.inject({ method: 'GET', url: '/api/state' })).json().runs.map((item: { id: number }) => item.id);
  assert.ok(ids.includes(running));
  assert.ok(!ids.includes(finished));
});
