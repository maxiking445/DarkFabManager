import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('GET /state reports the latest actual run of each job from the whole history', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'job-overview-'));
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('./index.ts');
  const { run } = await import('./db.ts');
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  for (const title of ['Ran', 'Never']) run("INSERT INTO scheduled_jobs(title,instructions,utc_time,scope) VALUES (?,'Inspect','11:00','global')", title);
  const add = (status: string, startedAt: string | null, jobId: number | null = 1) =>
    Number(run("INSERT INTO runs(ticket_id,role,provider,snapshot,status,result,job_id,started_at) VALUES (0,'implement','codex','{}',?,?,?,?)",
      status, JSON.stringify({ outcome: status }), jobId, startedAt).lastInsertRowid);
  add('fail', '2026-01-02 10:00:00');
  const latest = add('pass', '2026-01-02 10:00:00');
  add('blocked', '2026-01-01 10:00:00');
  add('queued', null);
  add('cancelled', null, 2);
  for (let i = 0; i < 101; i++) add('pass', '2026-02-01 00:00:00', null);

  const jobs = async () => (await app.inject({ method: 'GET', url: '/api/state' })).json().jobs;
  const [ran, never] = await jobs();
  assert.deepEqual(ran.last_run, { id: latest, status: 'pass', verdict: null, outcome: 'pass', started_at: '2026-01-02 10:00:00' });
  assert.equal(ran.queued, true);
  assert.equal(never.last_run, null);
  assert.equal(never.queued, false);

  const running = add('running', '2026-03-01 00:00:00');
  assert.equal((await jobs())[0].last_run.id, running);
});
