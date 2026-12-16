import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('bulk moves preflight the entire group and isolate execution failures', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-bulk-move-'));
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('./index.ts');
  const { run } = await import('./db.ts');
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  run("INSERT INTO projects(id,name,repo_path) VALUES (1,'Example',?)", join(dir, 'example'));
  run("INSERT INTO projects(id,name,repo_path) VALUES (2,'Other',?)", join(dir, 'other'));
  run("UPDATE settings SET value='true' WHERE key='paused'");
  run("INSERT INTO tickets(id,project_id,title,status,flag,revision) VALUES (1,1,'First','draft','blocked',3), (2,1,'Second','progress','question',4), (3,1,'Already there','ready_check','stale',5), (4,2,'Other project','draft','',1), (5,1,'Unrelated','draft','',1)");
  const ticket = async (id: number) => (await app.inject(`/api/tickets/${id}`)).json();
  const statePath = (id: number) => join(dir, 'ticket-state', `DF-${id}.json`);
  async function move(ids: number[], status: string, comment = '  Move together  ') {
    const response = await app.inject({
      method: 'POST',
      url: '/api/projects/1/tickets/move',
      payload: { ids, status, comment },
    });
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  }

  assert.deepEqual(await move([1, 2], 'done'), {
    moved: [], unchanged: [], failed: [1, 2].map(id => ({
      id, reason: 'Done is controlled by verification and merge',
    })),
  });
  assert.deepEqual(await move([1, 4, 99], 'todo'), {
    moved: [], unchanged: [], failed: [4, 99].map(id => ({
      id, reason: 'Ticket is unavailable on this board',
    })),
  });
  assert.deepEqual(await move([1], 'unknown'), {
    moved: [], unchanged: [], failed: [{ id: 1, reason: 'Invalid ticket move' }],
  });
  assert.equal((await ticket(1)).status, 'draft');
  assert.equal((await ticket(2)).status, 'progress');
  assert.deepEqual((await ticket(1)).comments, []);

  // The ticket's stored state remains readable, but the next atomic write will fail.
  const obstruction = `${statePath(2)}.${process.pid}.tmp`;
  mkdirSync(obstruction);
  const partial = await move([2, 1, 3, 1], 'ready_check');
  assert.deepEqual(partial.moved, [1]);
  assert.deepEqual(partial.unchanged, [3]);
  assert.deepEqual(partial.failed.map(({ id }: { id: number }) => id), [2]);
  assert.match(partial.failed[0].reason, /EISDIR/);
  const first = await ticket(1);
  assert.equal(first.status, 'ready_check');
  assert.equal(first.flag, '');
  assert.equal(first.approved_revision, 3);
  assert.deepEqual(first.comments.map(({ body }: { body: string }) => body), ['Move together']);
  assert.equal(JSON.parse(readFileSync(statePath(1), 'utf8')).status, 'ready_check');
  const second = await ticket(2);
  assert.equal(second.status, 'progress');
  assert.equal(second.flag, 'question');
  assert.equal(second.approved_revision, null);
  assert.deepEqual(second.comments, []);
  assert.equal(JSON.parse(readFileSync(statePath(2), 'utf8')).status, 'progress');
  assert.equal((await ticket(3)).flag, 'stale');
  assert.deepEqual((await ticket(3)).comments, []);
  assert.equal((await ticket(4)).status, 'draft');
  assert.equal((await ticket(5)).status, 'draft');

  rmdirSync(obstruction);
  assert.deepEqual(await move([2], 'ready_check'), { moved: [2], unchanged: [], failed: [] });
  assert.equal((await ticket(2)).approved_revision, 4);

  // A blank comment moves every ticket without creating an entry.
  const before = [(await ticket(1)).comments, (await ticket(2)).comments];
  assert.deepEqual(await move([1, 2], 'todo', ' \n\t '), { moved: [1, 2], unchanged: [], failed: [] });
  assert.deepEqual([(await ticket(1)).comments, (await ticket(2)).comments], before);
});
