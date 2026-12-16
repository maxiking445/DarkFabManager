import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('only explicit prerequisites gate a ticket; earlier open tickets and links do not', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-dep-gate-'));
  Object.assign(process.env, { DATA_DIR: join(dir, 'data'), PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('./app.ts');
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  const { run, row } = await import('./db.ts');
  const { requiredDone, workerCandidates } = await import('./engine/queue-order.ts');
  const repo = join(dir, 'projects', 'gate');
  mkdirSync(repo, { recursive: true });
  const projectId = Number(run('INSERT INTO projects(name,repo_path) VALUES (?,?)', 'Gate', repo).lastInsertRowid);
  const make = (title: string, status: string) => Number(run('INSERT INTO tickets(project_id,title,status) VALUES (?,?,?)', projectId, title, status).lastInsertRowid);
  const earlierOpen = make('Earlier open ticket', 'progress');
  const prerequisite = make('Explicit prerequisite', 'todo');
  const free = make('No prerequisites', 'todo');
  const linked = make('Linked only', 'todo');
  const blocked = make('Explicit dependent', 'todo');

  assert.equal(requiredDone(free), true, 'lower-ID open tickets must not block');
  assert.equal(requiredDone(blocked), true);

  run('INSERT INTO dependencies(ticket_id,depends_on) VALUES (?,?)', blocked, prerequisite);
  assert.equal(requiredDone(blocked), false, 'explicit prerequisite blocks until done');
  assert.equal(requiredDone(free), true);

  // Informational links never become prerequisites.
  const res = await app.inject({ method: 'POST', url: `/api/tickets/${linked}/links`, payload: { ticket_id: earlierOpen } });
  assert.equal(res.statusCode, 201);
  assert.equal(row('SELECT COUNT(*) AS n FROM ticket_links WHERE ticket_low=? AND ticket_high=?', earlierOpen, linked)?.n, 1);
  assert.equal(requiredDone(linked), true);
  assert.equal(row('SELECT COUNT(*) AS n FROM dependencies WHERE ticket_id=?', linked)?.n, 0);

  // The specification-conflict gate is independent of prerequisites.
  const waiting = (id: number) => workerCandidates('todo').find(ticket => ticket.id === id)?.queue_position != null;
  assert.equal(waiting(free), true);
  run("UPDATE tickets SET flag='conflict' WHERE id=?", free);
  assert.equal(waiting(free), false, 'unresolved specification conflict still gates');

  run("UPDATE tickets SET status='done' WHERE id=?", prerequisite);
  assert.equal(requiredDone(blocked), true, 'unblocks once the prerequisite is done');
});
