import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('agent comments display the current agent name and role; others keep their label', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-comment-'));
  Object.assign(process.env, { DATA_DIR: join(dir, 'data'), NODE_ENV: 'test' });
  const { app } = await import('./app.ts');
  const { db, run, row } = await import('./db.ts');
  const { comment } = await import('./engine/events.ts');
  t.after(async () => { await app.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
  run("UPDATE settings SET value='true' WHERE key='paused'");
  run("INSERT INTO projects(name,repo_path) VALUES ('Example',?)", dir);
  run("INSERT INTO tickets(project_id,title) VALUES (1,'Example')");
  const agent = row('SELECT id,name FROM agent_profiles ORDER BY id LIMIT 1')!;
  const display = async () => ((await app.inject({ method: 'GET', url: '/api/tickets/1' })).json().comments as any[]).map(c => c.author_display);

  comment(1, 'Alex (Tester)', 'agent', { agentId: Number(agent.id), roleKey: 'test', agentName: String(agent.name), roleName: 'Tester' });
  comment(1, 'Old agent', 'legacy-agent-label');
  await app.inject({ method: 'POST', url: '/api/tickets/1/comments', payload: { body: 'human' } });
  run("INSERT INTO comments(ticket_id,author,body) VALUES (1,'Clarification agent','legacy')");
  assert.deepEqual(await display(), [`${agent.name} (Tester)`, 'Old agent', 'User', 'Clarification agent']);

  run('UPDATE agent_profiles SET name=? WHERE id=?', 'Renamed', Number(agent.id));
  run("UPDATE role_catalog SET name='QA' WHERE key='test'");
  assert.equal((await display())[0], 'Renamed (QA)');

  run("DELETE FROM role_catalog WHERE key='test'");
  run('UPDATE comments SET agent_id=999 WHERE id=1');
  assert.equal((await display())[0], `${agent.name} (Tester)`);
});
