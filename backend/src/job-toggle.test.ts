import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('PATCH /api/jobs/:id/enabled toggles only the enabled flag', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-toggle-'));
  process.env.DATA_DIR = dir;
  process.env.PROJECT_ROOT = dir;
  process.env.NODE_ENV = 'test';
  const { app } = await import('./index.ts');
  const { run, row } = await import('./db.ts');
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  run("INSERT INTO scheduled_jobs(scope,title,instructions,utc_time,timezone,enabled) VALUES ('global','J','Do','03:00','Europe/Berlin',1)");
  const patch = (id: number, payload: unknown) => app.inject({ method: 'PATCH', url: `/api/jobs/${id}/enabled`, payload: payload as object });
  const before: any = row('SELECT * FROM scheduled_jobs WHERE id=1');
  assert.equal((await patch(1, { enabled: false })).statusCode, 200);
  const off: any = row('SELECT * FROM scheduled_jobs WHERE id=1');
  assert.equal(off.enabled, 0);
  assert.deepEqual({ ...off, enabled: 1 }, { ...before });
  assert.equal((await patch(1, { enabled: true })).statusCode, 200);
  assert.equal((row('SELECT enabled FROM scheduled_jobs WHERE id=1') as any).enabled, 1);
  assert.equal((await patch(1, { enabled: 'x' })).statusCode, 400);
  assert.equal((await patch(999, { enabled: true })).statusCode, 404);
});
