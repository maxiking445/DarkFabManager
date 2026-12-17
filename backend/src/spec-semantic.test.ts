import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Opt-in because it calls a real model: DARKFAB_SEMANTIC_TEST=claude (or codex) npm test -w backend
const provider = process.env.DARKFAB_SEMANTIC_TEST;

test('a real clarification agent detects a conflict with a completed ticket', { skip: !provider && 'set DARKFAB_SEMANTIC_TEST to run', timeout: 600_000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-semantic-'));
  Object.assign(process.env, { DATA_DIR: join(dir, 'data'), NODE_ENV: 'test' });
  const { db, row, rows, run } = await import('./db.ts');
  const { effective } = await import('./engine/context.ts');
  const { perform } = await import('./engine/runner.ts');
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  run("UPDATE settings SET value='true' WHERE key='paused'");
  run("INSERT INTO projects(name,repo_path) VALUES ('Shop',?)", dir);
  // The clash is only visible from the meaning: neither ticket names the other or reuses its wording.
  run("INSERT INTO tickets(project_id,title,status,acceptance) VALUES (1,'Order history retention','done','Every order stays visible to the customer permanently.')");
  run("INSERT INTO tickets(project_id,title,status,desired_behavior,acceptance) VALUES (1,'Tidy up the account page','ready_check','Purchases older than one year are erased automatically.','After twelve months a purchase no longer appears anywhere in the account.')");
  const snapshot = effective(row('SELECT * FROM tickets WHERE id=2')!, 'clarify');
  const runId = Number(run("INSERT INTO runs(ticket_id,role,provider,snapshot,status) VALUES (2,'clarify',?,?,'running')", provider!, JSON.stringify(snapshot)).lastInsertRowid);
  await perform(runId);

  const comments = JSON.stringify(rows('SELECT body FROM comments WHERE ticket_id=2'));
  assert.equal(rows('SELECT * FROM spec_conflicts WHERE ticket_id=2').length, 1, comments);
  assert.equal(row('SELECT status FROM tickets WHERE id=2')!.status, 'ready_check');
  assert.equal(row('SELECT flag FROM tickets WHERE id=2')!.flag, 'needs_human');
  assert.equal(rows('SELECT * FROM ticket_links').length, 1);
  assert.match(comments, /DF-1\b/);
  t.diagnostic(comments);
});
