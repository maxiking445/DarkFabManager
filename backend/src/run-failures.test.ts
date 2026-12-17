import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('a failing global run stores, streams and returns redacted diagnostics in its log', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-failure-'));
  const oldPath = process.env.PATH;
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test', PATH: `${dir}:${oldPath}`, MY_TOKEN: 'zq7' });
  writeFileSync(join(dir, 'codex'), `#!/bin/sh
cat >/dev/null
echo 'GET /api?search=querysecret#fragsecret HTTP 502 using zq7' >&2
echo 'Enter code: ABCD-1234' >&2
exit 3
`);
  chmodSync(join(dir, 'codex'), 0o755);
  const { app } = await import('./index.ts');
  const { run, row, rows } = await import('./db.ts');
  const { triggerJob } = await import('./engine/jobs.ts');
  const { listeners } = await import('./engine/events.ts');
  const streamed: string[] = [];
  const listener = (event: { type: string }) => { streamed.push(JSON.stringify(event)); };
  listeners.add(listener);
  t.after(async () => { listeners.delete(listener); await app.close(); process.env.PATH = oldPath; delete process.env.MY_TOKEN; rmSync(dir, { recursive: true, force: true }); });
  run("INSERT INTO scheduled_jobs(scope,title,instructions,utc_time,timezone,enabled) VALUES ('global','Report /api?token=titlequery#titlefrag','Call GET api/v1/items#instructionfrag','03:00','Europe/Berlin',1)");
  const { runId } = triggerJob(1) as { runId: number };
  for (let i = 0; i < 100 && row('SELECT status FROM runs WHERE id=?', runId)!.status === 'running'; i++) await new Promise(resolve => setTimeout(resolve, 50));

  const stored = row('SELECT status,result,job_title,snapshot FROM runs WHERE id=?', runId)!;
  const log = rows('SELECT message FROM events WHERE run_id=?', runId).map(entry => entry.message).join('\n');
  assert.equal(stored.status, 'blocked');
  assert.match(log, /Failed request: global job "Report \/api\?token=\[REDACTED\]" via codex/);
  assert.match(log, /exit code: 3/);
  assert.match(log, /GET \/api\?search=\[REDACTED\] HTTP 502/);
  assert.equal(stored.job_title, 'Report /api?token=[REDACTED]');
  for (const output of [log, String(stored.result), String(stored.job_title), String(stored.snapshot), streamed.join('\n')]) assert.doesNotMatch(output, /querysecret|fragsecret|titlequery|titlefrag|instructionfrag|zq7|ABCD-1234/);

  run("UPDATE settings SET value=? WHERE key='limits'", JSON.stringify({ clarify: 0, implement: 0, test: 0 }));
  const project = Number(run("INSERT INTO projects(name,repo_path,github_repo) VALUES ('p',?,'o/r')", dir).lastInsertRowid);
  const job = Number(run("INSERT INTO scheduled_jobs(project_id,scope,title,instructions,utc_time,timezone,enabled) VALUES (?,'project','Sync api/v1/items#projectfrag','Use /api?key=projectquery','03:00','Europe/Berlin',1)", project).lastInsertRowid);
  streamed.length = 0;
  const queued = triggerJob(job) as { runId: number };
  const record = row('SELECT ticket_id,job_title,snapshot FROM runs WHERE id=?', queued.runId)!;
  const ticket = row('SELECT * FROM tickets WHERE id=?', record.ticket_id)!;
  assert.equal(record.job_title, 'Sync api/v1/items');
  assert.doesNotMatch(JSON.stringify([record, ticket, streamed]), /projectfrag|projectquery/);
});
