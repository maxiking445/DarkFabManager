import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('Code Review is its own column with its own queue, reviewer-only merge guard and shared repair counter', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-review-'));
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('./index.ts');
  const { run, row, rows } = await import('./db.ts');
  const { queue, recover } = await import('./engine/index.ts');
  const { merge } = await import('./engine/pull-requests.ts');
  const { applyResult } = await import('./engine/runner.ts');
  const { ticketColumns } = await import('@darkfab/contract/ticket-status');
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

  assert.deepEqual(ticketColumns.map(([key]) => key), ['draft', 'ready_check', 'todo', 'progress', 'test', 'review', 'done']);

  run("INSERT INTO projects(name,repo_path) VALUES ('Example',?)", dir);
  const add = (status: string) => Number(run("INSERT INTO tickets(project_id,title,status,approved_revision,revision) VALUES (1,'T',?,1,1)", status).lastInsertRowid);

  // A ticket in Code Review is queued for the review role and waits visibly while the reviewer is busy.
  const waiting = add('review');
  run("INSERT INTO agent_profiles(name,role,roles,provider,model) VALUES ('Rev','review','[\"review\"]','codex','m')");
  assert.equal(queue().find(e => e.ticket_id === waiting)?.role, 'review');
  run("INSERT INTO runs(role,provider,model,snapshot,ticket_id,status) VALUES ('review','codex','m','{}',?, 'running')", waiting);
  const second = add('review');
  assert.match(queue().find(e => e.ticket_id === second)!.reason, /Waiting for a free reviewer worker \(1\/1 busy\)/);
  run("UPDATE runs SET status='pass'");

  // Legacy tickets waiting for review inside the Test column move over.
  const legacy = add('test'); run("UPDATE tickets SET flag='review_pending' WHERE id=?", legacy);
  recover();
  const moved = row('SELECT status,flag FROM tickets WHERE id=?', legacy)!;
  assert.deepEqual({ ...moved }, { status: 'review', flag: '' });

  // Nobody merges without an approval of the current commit.
  const unapproved = add('review');
  await merge(row('SELECT * FROM tickets WHERE id=?', unapproved), {}, dir, 'abc', 'base');
  assert.equal(row('SELECT status FROM tickets WHERE id=?', unapproved)!.status, 'review');
  assert.match(String(row('SELECT wait_reason FROM tickets WHERE id=?', unapproved)!.wait_reason), /code review approval/);
  run("INSERT INTO checks(ticket_id,kind,status,evidence,head_sha) VALUES (?,'review','pass','ok','other')", unapproved);
  await merge(row('SELECT * FROM tickets WHERE id=?', unapproved), {}, dir, 'abc', 'base');
  assert.equal(row('SELECT status FROM tickets WHERE id=?', unapproved)!.status, 'review', 'approval of an older commit does not count');

  // A failed review returns to Implement with the remark; the repair counter is shared and escalates after three rounds.
  const rejected = add('review');
  run("INSERT INTO runs(role,provider,model,snapshot,ticket_id,status) VALUES ('review','codex','m','{}',?, 'running')", rejected);
  const runId = Number(row('SELECT id FROM runs WHERE ticket_id=?', rejected)!.id);
  const p = row('SELECT * FROM projects WHERE id=1')!;
  const fail = { outcome: 'fail' as const, summary: 'SQL injection in search', evidence: ['db.ts:10'], questions: [], conflicts: [] };
  const git = await import('node:child_process');
  git.execFileSync('git', ['init', '-q', dir]);
  git.execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x']);
  git.execFileSync('git', ['-C', dir, 'update-ref', 'FETCH_HEAD', 'HEAD']);
  await applyResult(row('SELECT * FROM tickets WHERE id=?', rejected)!, p, 'review', fail, runId, dir);
  assert.deepEqual({ ...row('SELECT status,flag FROM tickets WHERE id=?', rejected)! }, { status: 'todo', flag: 'repair' });
  assert.match(String(rows('SELECT body FROM comments WHERE ticket_id=?', rejected).at(-1)!.body), /SQL injection/);
  run('UPDATE tickets SET status=\'test\',repair_count=3 WHERE id=?', rejected);
  await applyResult(row('SELECT * FROM tickets WHERE id=?', rejected)!, p, 'test', { ...fail, summary: 'tests fail' }, runId, dir);
  assert.deepEqual({ ...row('SELECT status,flag FROM tickets WHERE id=?', rejected)! }, { status: 'draft', flag: 'needs_human' });

  // Failed required GitHub checks share the counter and escalate to Draft as well.
  const { routeFailedChecks } = await import('./engine/pull-requests.ts');
  const checked = add('review'); run('UPDATE tickets SET repair_count=3 WHERE id=?', checked);
  routeFailedChecks(checked);
  assert.deepEqual({ ...row('SELECT status,flag FROM tickets WHERE id=?', checked)! }, { status: 'draft', flag: 'needs_human' });

  // A passing test never merges: it enters Code Review.
  const tested = add('test');
  await applyResult(row('SELECT * FROM tickets WHERE id=?', tested)!, p, 'test', { outcome: 'pass', summary: 'ok', evidence: [], questions: [], conflicts: [] }, runId, dir);
  assert.equal(row('SELECT status FROM tickets WHERE id=?', tested)!.status, 'review');

  // An approval of the commit against another target branch commit does not count either.
  run("INSERT INTO checks(ticket_id,kind,status,evidence,head_sha,base_sha) VALUES (?,'review','pass','ok','abc','old')", unapproved);
  await merge(row('SELECT * FROM tickets WHERE id=?', unapproved), {}, dir, 'abc', 'new');
  assert.match(String(row('SELECT wait_reason FROM tickets WHERE id=?', unapproved)!.wait_reason), /code review approval/);

  // Pending checks: a target branch that moved after the approval sends the ticket back to Test.
  const { pollChecks } = await import('./engine/verification.ts');
  const worktree = join(dir, 'worktrees', `ticket-${unapproved}`);
  const sh = (...args: string[]) => git.execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe' }).toString().trim();
  sh('init', '-q', '-b', 'main', worktree);
  sh('-C', worktree, 'commit', '-q', '--allow-empty', '-m', 'approved');
  sh('-C', worktree, 'remote', 'add', 'origin', worktree);
  const head = sh('-C', worktree, 'rev-parse', 'HEAD');
  run("UPDATE projects SET target_branch='main' WHERE id=1");
  run("INSERT INTO checks(ticket_id,kind,status,evidence,head_sha,base_sha) VALUES (?,'review','pass','ok',?,'older-target')", unapproved, head);
  run("UPDATE tickets SET flag='checks_pending' WHERE id=?", unapproved);
  await pollChecks();
  assert.deepEqual({ ...row('SELECT status,flag FROM tickets WHERE id=?', unapproved)! }, { status: 'test', flag: '' });
  assert.equal(rows("SELECT * FROM checks WHERE ticket_id=? AND kind='review'", unapproved).length, 0);

  // The approval comment names the reviewed commit and the criteria; an ineligible assigned agent is no reviewer.
  const approving = add('review');
  run('UPDATE tickets SET approved_revision=2 WHERE id=?', approving);
  await applyResult(row('SELECT * FROM tickets WHERE id=?', approving)!, p, 'review', { outcome: 'pass', summary: 'fine', evidence: [], questions: [], conflicts: [] }, runId, dir);
  const note = String(rows('SELECT body FROM comments WHERE ticket_id=?', approving).at(-1)!.body);
  assert.ok(note.includes(sh('-C', dir, 'rev-parse', 'HEAD')));
  assert.match(note, /security, architecture, correctness, maintainability, compliance/);
  const { assignedAgent } = await import('./engine/context.ts');
  const coder = Number(run("INSERT INTO agent_profiles(name,role,roles,provider,model) VALUES ('Dev','implement','[\"implement\"]','codex','m')").lastInsertRowid);
  run('UPDATE tickets SET agent_assignments=? WHERE id=?', JSON.stringify({ review: coder }), approving);
  assert.equal(assignedAgent(row('SELECT * FROM tickets WHERE id=?', approving), 'review'), undefined);
});
