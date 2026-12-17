import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('failed and cancelled ticket runs keep redacted errors and logs when reopened', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-ticket-failure-'));
  const oldPath = process.env.PATH;
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test', PATH: `${dir}:${oldPath}`, MY_TOKEN: 'q7z' });
  const codex = (body: string) => { writeFileSync(join(dir, 'codex'), `#!/bin/sh\ncat >/dev/null\n${body}\n`); chmodSync(join(dir, 'codex'), 0o755); };
  const { app } = await import('./index.ts');
  const { run, row } = await import('./db.ts');
  const { perform } = await import('./engine/runner.ts');
  t.after(async () => { await app.close(); process.env.PATH = oldPath; delete process.env.MY_TOKEN; rmSync(dir, { recursive: true, force: true }); });
  // Paused, so the scheduler does not pick the tickets up again.
  run("INSERT INTO settings(key,value) VALUES ('paused','true') ON CONFLICT(key) DO UPDATE SET value=excluded.value");
  const projectId = Number(run('INSERT INTO projects(name,repo_path) VALUES (?,?)', 'Example', dir).lastInsertRowid);
  const startRun = () => {
    const ticketId = Number(run("INSERT INTO tickets(project_id,title,status) VALUES (?,'Broken','ready_check')", projectId).lastInsertRowid);
    return Number(run("INSERT INTO runs(ticket_id,role,provider,status,snapshot) VALUES (?,'clarify','codex','running','{}')", ticketId).lastInsertRowid);
  };
  const reopen = async (id: number) => {
    const state = (await app.inject(`/api/state?run=${id}`)).json();
    const events = (await app.inject(`/api/runs/${id}/events`)).json() as { kind: string; message: string }[];
    return { stored: state.runs.find((item: any) => item.id === id), log: events.map(item => `${item.kind}: ${item.message}`).join('\n') };
  };

  const answer = JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify({"outcome":"fail","summary":"Upstream HTTP 502 for GET /api?q=hidden1 using preq7zpost","evidence":["Cookie: sid=hidden2"],"questions":[],"conflicts":[]}) } });
  codex(`echo '${answer}'`);
  const failed = startRun();
  await perform(failed);
  let { stored, log } = await reopen(failed);
  assert.equal(stored.status, 'fail');
  assert.match(stored.result.summary, /Upstream HTTP 502 for GET \/api\?q=\[REDACTED\]/);
  assert.match(stored.result.request, /^clarify run for DF-\d+ via codex$/);
  assert.match(log, /error: Failed request: clarify run for DF-\d+ via codex\nUpstream HTTP 502/);
  assert.doesNotMatch(JSON.stringify(stored) + log, /hidden1|hidden2|q7z/);

  codex('exec sleep 30');
  const cancelled = startRun();
  const running = perform(cancelled);
  assert.equal((await app.inject({ method: 'POST', url: `/api/runs/${cancelled}/cancel` })).statusCode, 200);
  await running;
  ({ stored, log } = await reopen(cancelled));
  assert.equal(row('SELECT status FROM runs WHERE id=?', cancelled)!.status, 'cancelled');
  assert.ok(stored.result.error);
  assert.match(log, /Failed request: clarify run/);
});
