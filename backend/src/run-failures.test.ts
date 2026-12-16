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
  // The 'scheduler' notice echoes the job's own configuration; only run diagnostics are checked.
  const listener = (event: { type: string }) => { if (event.type !== 'scheduler') streamed.push(JSON.stringify(event)); };
  listeners.add(listener);
  t.after(async () => { listeners.delete(listener); await app.close(); process.env.PATH = oldPath; delete process.env.MY_TOKEN; rmSync(dir, { recursive: true, force: true }); });
  run("INSERT INTO scheduled_jobs(scope,title,instructions,utc_time,timezone,enabled) VALUES ('global','Report /api?token=titlequery#titlefrag','Do','03:00','Europe/Berlin',1)");
  const { runId } = triggerJob(1) as { runId: number };
  for (let i = 0; i < 100 && row('SELECT status FROM runs WHERE id=?', runId)!.status === 'running'; i++) await new Promise(resolve => setTimeout(resolve, 50));

  const stored = row('SELECT status,result FROM runs WHERE id=?', runId)!;
  const log = rows('SELECT message FROM events WHERE run_id=?', runId).map(entry => entry.message).join('\n');
  assert.equal(stored.status, 'blocked');
  assert.match(log, /Failed request: global job "Report \/api\?token=\[REDACTED\]" via codex/);
  assert.match(log, /exit code: 3/);
  assert.match(log, /GET \/api\?search=\[REDACTED\] HTTP 502/);
  for (const output of [log, String(stored.result), streamed.join('\n')]) assert.doesNotMatch(output, /querysecret|fragsecret|titlequery|titlefrag|zq7|ABCD-1234/);
});
