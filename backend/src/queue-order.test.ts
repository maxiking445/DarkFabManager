import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('legacy priority is ignored and workers take tickets in approval time and ID order', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-queue-order-'));
  Object.assign(process.env, { DATA_DIR: join(dir, 'data'), PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('./app.ts');
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  const { importProjectTickets, run, rows } = await import('./db.ts');
  const { dispatchWorkers } = await import('./engine/dispatch.ts');
  const repo = join(dir, 'projects', 'legacy');
  const specs = join(repo, '.darkfab', 'tickets');
  const states = join(dir, 'data', 'ticket-state');
  mkdirSync(specs, { recursive: true });
  mkdirSync(states, { recursive: true });
  const projectId = Number(run('INSERT INTO projects(name,repo_path) VALUES (?,?)', 'Legacy', repo).lastInsertRowid);
  run("UPDATE settings SET value='true' WHERE key='paused'");
  run("UPDATE settings SET value=? WHERE key='limits'", JSON.stringify({ clarify: 1 }));
  run("UPDATE agent_profiles SET enabled=0 WHERE role='clarify'");

  for (const [id, priority, approvedAt] of [[101, 1, '2026-01-03'], [102, 4, '2026-01-02'], [103, 2, '2026-01-02']] as const) {
    writeFileSync(join(specs, `DF-${id}.json`), JSON.stringify({
      id, title: `Legacy ticket ${id}`, priority,
      // Exercise reservation without launching an external agent.
      role_models: { clarify: { provider: 'unavailable', model: '' } }
    }));
    writeFileSync(join(states, `DF-${id}.json`), JSON.stringify({
      status: 'ready_check', approved_revision: 1, approved_at: `${approvedAt} 00:00:00`
    }));
  }
  assert.equal(importProjectTickets(projectId), 3);
  const state = (await app.inject('/api/state')).json();
  const tickets = state.tickets.filter((ticket: { project_id: number }) => ticket.project_id === projectId);
  assert.deepEqual(tickets.map((ticket: { id: number }) => ticket.id), [101, 102, 103]);
  assert.ok(tickets.every((ticket: object) => !Object.hasOwn(ticket, 'priority')));
  const detail = (await app.inject('/api/tickets/102')).json();
  assert.equal(detail.title, 'Legacy ticket 102');
  assert.equal(Object.hasOwn(detail, 'priority'), false);

  const queueResponse = await app.inject('/api/queue');
  assert.equal(queueResponse.statusCode, 200, queueResponse.body);
  const entries = queueResponse.json();
  assert.deepEqual(entries.map((entry: { ticket_id: number; position: number }) => [entry.ticket_id, entry.position]), [
    [102, 1], [103, 2], [101, 3]
  ]);
  assert.ok(entries.every((entry: object) => !Object.hasOwn(entry, 'priority')));

  dispatchWorkers();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(rows('SELECT ticket_id FROM runs ORDER BY id').map(entry => entry.ticket_id), [102]);
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(join(specs, 'DF-102.json'), 'utf8')), 'priority'), false);
});
