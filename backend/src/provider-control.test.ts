import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('provider switches block new work, and only a successful trial ends a quota pause', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-providers-'));
  // A stand-in for the Codex CLI whose behaviour is chosen per step.
  const answer = JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify({ outcome: 'pass', summary: 'Clear', evidence: [], questions: [], conflicts: [] }) } });
  writeFileSync(join(dir, 'answer'), answer + '\n');
  writeFileSync(join(dir, 'codex'), `#!/bin/sh
cat >/dev/null
mode="$(cat '${dir}/mode')"
: > '${dir}/started'
sleep 0.3
case "$mode" in
  slow) sleep 2; cat '${dir}/answer' ;;
  quota) echo 'Usage limit reached. Try again in 2 hours.' >&2; exit 1 ;;
  broken) echo 'segmentation fault' >&2; exit 1 ;;
  *) cat '${dir}/answer' ;;
esac
`);
  chmodSync(join(dir, 'codex'), 0o755);
  const path = process.env.PATH;
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test', PATH: `${dir}:${path}` });
  const mode = (value: string) => writeFileSync(join(dir, 'mode'), value);

  const { app } = await import('./index.ts');
  const { run, row, rows, setting } = await import('./db.ts');
  const { queue, tick } = await import('./engine/index.ts');
  const { cooldowns } = await import('./engine/cooldown.ts');
  t.after(async () => { process.env.PATH = path; await app.close(); rmSync(dir, { recursive: true, force: true }); });

  const call = async (method: 'PUT' | 'POST', url: string, payload?: object) => app.inject({ method, url, payload });
  const running = () => rows("SELECT * FROM runs WHERE status='running'");
  const runs = () => Number(row('SELECT COUNT(*) AS n FROM runs')!.n);
  const settle = async () => { while (running().length) await new Promise(resolve => setTimeout(resolve, 20)); };

  run("INSERT INTO projects(name,repo_path) VALUES ('Example',?)", dir);
  run("UPDATE settings SET value=? WHERE key='limits'", JSON.stringify({ clarify: 3, implement: 0, test: 0 }));
  const add = () => Number(run("INSERT INTO tickets(project_id,title,status) VALUES (1,'T','ready_check')").lastInsertRowid);

  assert.equal((await call('PUT', '/api/providers/github/enabled', { enabled: false })).statusCode, 404);
  assert.equal((await call('PUT', '/api/providers/codex/enabled', {})).statusCode, 400);
  assert.equal((await call('PUT', '/api/providers/codex/enabled', { enabled: false })).statusCode, 200);
  assert.deepEqual(JSON.parse(setting('disabledProviders')), ['codex'], 'the switch is persisted');
  const first = add();
  mode('quota');
  await tick();
  await call('POST', '/api/workers/resume');
  assert.equal(runs(), 0, 'a disabled provider gets no work');
  assert.match(queue()[0].reason, /Provider codex is disabled/);
  assert.equal((await call('POST', '/api/providers/codex/resume', { model: '' })).statusCode, 409);

  // Enabling dispatches at once; running work survives disabling and its quota error is still recorded.
  await call('PUT', '/api/providers/codex/enabled', { enabled: true });
  assert.equal(running().length, 1);
  await call('PUT', '/api/providers/codex/enabled', { enabled: false });
  assert.equal(running().length, 1, 'the active run is not cleared');
  await settle();
  const [pause] = cooldowns();
  assert.match(pause.reason, /Usage limit reached/);
  assert.ok(new Date(pause.until).getTime() - Date.now() > 115 * 60_000, 'paused until the reported reset');
  assert.equal(pause.unverified, false);

  assert.equal((await call('POST', '/api/workers/resume')).json().retried, 0, 'disabled providers are skipped');
  assert.equal(cooldowns()[0].until, pause.until);
  await call('PUT', '/api/providers/codex/enabled', { enabled: true });
  assert.equal(runs(), 1, 'enabling respects the cooldown');

  // Resume all allows exactly one trial, also when pressed twice. A failed trial proves nothing.
  add(); add();
  mode('broken');
  assert.equal((await call('POST', '/api/workers/resume')).json().retried, 1);
  await call('POST', '/api/workers/resume');
  assert.equal(running().length, 1);
  await settle();
  assert.equal(runs(), 2, 'no retry loop after an inconclusive trial');
  assert.equal(cooldowns()[0].unverified, true);
  assert.ok(new Date(cooldowns()[0].until) > new Date());

  // A renewed quota error pauses again.
  mode('quota');
  await call('POST', '/api/workers/resume');
  await settle();
  assert.equal(runs(), 3);
  assert.equal(cooldowns()[0].unverified, false);
  assert.ok(row('SELECT 1 FROM tickets WHERE id=?', first));

  // Answers that are not a success never count as recovery, even when the CLI call itself worked.
  const reply = (outcome: string, summary: string, extra: object = {}) => writeFileSync(join(dir, 'answer'), JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify({ outcome, summary, evidence: [], questions: [], conflicts: [], ...extra }) } }) + '\n');
  mode('ok');
  for (const [outcome, summary, extra] of [
    ['blocked', 'Authentication required', {}],
    ['blocked', 'Network timeout', {}],
    ['blocked', 'Something went wrong', {}],
    ['fail', 'The work could not be done', {}],
    ['fail', 'Limit hit, try again in 3 hours', { errorType: 'quota' }],
  ] as const) {
    reply(outcome, summary, extra);
    add();
    const before = runs();
    await call('POST', '/api/workers/resume');
    await settle();
    assert.equal(runs(), before + 1, `${summary}: one trial, no retry loop`);
    assert.equal(cooldowns().length, 1, `${summary}: still paused`);
    assert.ok(new Date(cooldowns()[0].until) > new Date(), `${summary}: waits before the next trial`);
  }
  assert.ok(new Date(cooldowns()[0].until).getTime() - Date.now() > 175 * 60_000, 'a quota result pauses until its reported reset');

  // A clarification reporting the limit as a failure, without errorType, is no question for the user.
  run("UPDATE tickets SET status='done',flag=''");
  for (const [outcome, extra] of [['fail', {}], ['fail', { questions: ['Retry later?'] }], ['blocked', {}]] as const) {
    run('DELETE FROM agent_cooldowns');
    reply(outcome, 'Usage limit reached. Try again in 2 hours.', extra);
    const id = add();
    await tick();
    await settle();
    assert.ok(new Date(cooldowns()[0]?.until).getTime() - Date.now() > 115 * 60_000, `${outcome}: paused until the reported reset`);
    assert.deepEqual({ ...row('SELECT status,flag FROM tickets WHERE id=?', id) }, { status: 'ready_check', flag: '' }, `${outcome}: stays queued`);
    run("UPDATE tickets SET status='done' WHERE id=?", id);
  }

  // A clarification that merely asks about quotas pauses nothing.
  run('DELETE FROM agent_cooldowns');
  reply('fail', 'Quota handling is unspecified', { questions: ['How long should a quota pause last?'] });
  const unclear = add();
  await tick();
  await settle();
  assert.equal(cooldowns().length, 0);
  assert.equal(row('SELECT flag FROM tickets WHERE id=?', unclear)!.flag, 'question');
  run("UPDATE tickets SET status='done',flag=''");

  reply('pass', 'Clear');
  run("INSERT INTO agent_cooldowns(provider,model,until,reason,attempts) SELECT provider,model,?,'Usage limit reached',1 FROM runs ORDER BY id DESC LIMIT 1", new Date().toISOString());
  add();
  await call('POST', '/api/workers/resume');
  assert.equal(running().length, 1, 'still a single trial');
  assert.equal(cooldowns().length, 1, 'not recovered before the trial has succeeded');
  await settle();
  assert.equal(cooldowns().length, 0);

  // Overlapping runs: a success that started before a quota error must not erase the newer pause.
  const { triggerJob } = await import('./engine/jobs.ts');
  run("UPDATE tickets SET status='done',flag=''");
  run("UPDATE settings SET value=? WHERE key='limits'", JSON.stringify({ clarify: 3, implement: 1, test: 0 }));
  run("INSERT INTO scheduled_jobs(title,instructions,utc_time,scope,enabled) VALUES ('Global','Report','00:00','global',0)");
  const startOlder = async (start: () => unknown) => {
    rmSync(join(dir, 'started'), { force: true });
    mode('slow');
    await start();
    while (!existsSync(join(dir, 'started'))) await new Promise(resolve => setTimeout(resolve, 20));
  };
  for (const [label, start] of [
    ['ticket run', async () => { add(); await tick(); }],
    ['global job', () => triggerJob(1)],
  ] as const) {
    run('DELETE FROM agent_cooldowns');
    run("UPDATE tickets SET status='done',flag=''");
    await startOlder(start);
    const older = running()[0].id;
    mode('quota');
    add();
    await tick();
    assert.equal(running().length, 2, `${label}: runs overlap`);
    while (running().length > 1) await new Promise(resolve => setTimeout(resolve, 20));
    const [newer] = cooldowns();
    await settle();
    assert.equal(row('SELECT status FROM runs WHERE id=?', older)!.status, 'pass', `${label}: the older run succeeds`);
    assert.deepEqual(cooldowns(), [newer], `${label}: the newer pause survives`);
  }

  // A global job of a disabled provider waits in the queue and starts when the provider is enabled.
  run('DELETE FROM agent_cooldowns');
  run("UPDATE tickets SET status='done',flag=''");
  mode('ok');
  await call('PUT', '/api/providers/codex/enabled', { enabled: false });
  // Its own job: the same one cannot be requested again within two seconds.
  const jobId = Number(run("INSERT INTO scheduled_jobs(title,instructions,utc_time,scope,enabled) VALUES ('Waiting','Report','00:00','global',0)").lastInsertRowid);
  const waiting = (triggerJob(jobId) as { runId: number }).runId;
  const status = () => row('SELECT status FROM runs WHERE id=?', waiting)!.status;
  await call('POST', '/api/workers/resume');
  assert.equal(status(), 'queued', 'a disabled provider gets no global work');
  assert.equal(queue().find(entry => entry.run_id === waiting)!.reason, 'Provider codex is disabled');
  await call('PUT', '/api/providers/codex/enabled', { enabled: true });
  assert.equal(status(), 'running');
  await settle();
  assert.equal(status(), 'pass');
});
