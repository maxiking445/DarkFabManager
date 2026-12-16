import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('cron jobs are validated, repeat within a day and start each occurrence once', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-cron-'));
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('./index.ts');
  const { run, row, rows } = await import('./db.ts');
  const { tick } = await import('./engine/index.ts');
  const { triggerJob } = await import('./engine/jobs.ts');
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-06-10T12:00:30Z') });
  run("INSERT INTO projects(name,repo_path) VALUES ('Example',?)", dir);
  run("UPDATE settings SET value=? WHERE key='limits'", JSON.stringify({ clarify: 0, implement: 0, test: 0 }));
  run("UPDATE settings SET value='false' WHERE key='paused'");

  const body = { project_id: 1, title: 'Often', instructions: 'Inspect', timezone: 'Europe/Berlin', cron: '*/3 * * * *' };
  const invalid = await app.inject({ method: 'POST', url: '/api/jobs', payload: { ...body, cron: '61 * * * *' } });
  assert.equal(invalid.statusCode, 400);
  assert.match(invalid.body, /Invalid cron expression: Minute/);
  assert.equal((await app.inject({ method: 'POST', url: '/api/jobs', payload: { ...body, cron: '' } })).statusCode, 400);
  assert.equal(rows('SELECT * FROM scheduled_jobs').length, 0);
  assert.equal((await app.inject({ method: 'POST', url: '/api/jobs', payload: body })).statusCode, 201);

  const job = () => row('SELECT * FROM scheduled_jobs WHERE id=1')!;
  const scheduled = () => rows("SELECT * FROM runs WHERE trigger_source='scheduled'").length;
  assert.equal(job().next_run, '2026-06-10T12:03:00.000Z');
  await tick();
  assert.equal(scheduled(), 0);

  t.mock.timers.setTime(Date.parse('2026-06-10T12:03:02Z'));
  await tick();
  await tick();
  assert.equal(scheduled(), 1);
  assert.equal(job().next_run, '2026-06-10T12:06:00.000Z');
  // A stale reservation, as after a restart, cannot start the same occurrence again.
  assert.equal((triggerJob(1, '2026-06-10T12:03:00.000Z') as { status?: number }).status, 409);
  assert.equal(row('SELECT title FROM tickets WHERE id=1')!.title, 'Often (2026-06-10 14:03)');

  // Several missed occurrences collapse into one run.
  t.mock.timers.setTime(Date.parse('2026-06-10T12:20:00Z'));
  await tick();
  await tick();
  assert.equal(scheduled(), 2);
  assert.equal(job().next_run, '2026-06-10T12:21:00.000Z');

  // Editing other fields keeps a pending occurrence; re-enabling does not make up missed ones.
  t.mock.timers.setTime(Date.parse('2026-06-10T12:22:00Z'));
  await app.inject({ method: 'PUT', url: '/api/jobs/1', payload: { ...body, title: 'Renamed' } });
  assert.equal(job().next_run, '2026-06-10T12:21:00.000Z');
  await app.inject({ method: 'PATCH', url: '/api/jobs/1/enabled', payload: { enabled: false } });
  await app.inject({ method: 'PATCH', url: '/api/jobs/1/enabled', payload: { enabled: true } });
  assert.equal(job().next_run, '2026-06-10T12:24:00.000Z');

  // Switching back to a daily time drops the cron state.
  await app.inject({ method: 'PUT', url: '/api/jobs/1', payload: { ...body, cron: '', utc_time: '23:00' } });
  assert.deepEqual([job().cron, job().next_run, job().utc_time], ['', '', '23:00']);
});
