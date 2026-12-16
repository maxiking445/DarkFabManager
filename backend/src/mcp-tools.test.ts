import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';

const dir = mkdtempSync(join(tmpdir(), 'darkfab-mcp-'));
const token = 'test-admin-token-0123456789';
Object.assign(process.env, { DATA_DIR: join(dir, 'data'), PROJECT_ROOT: join(dir, 'projects'), NODE_ENV: 'test', DARKFAB_MCP_ADMIN_TOKEN: token });
mkdirSync(process.env.PROJECT_ROOT!, { recursive: true });

test('MCP management tools', async t => {
  const { app } = await import('./app.ts');
  const { run } = await import('./db.ts');
  const { mcpTools } = await import('./services/mcp-tools.ts');
  const { command } = await import('./process.ts');
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

  const rpc = async (method: string, params?: unknown, authorization = `Bearer ${token}`) =>
    (await app.inject({ method: 'POST', url: '/mcp', headers: { authorization }, payload: { jsonrpc: '2.0', id: 1, method, params: params as any } })).json();
  const call = (name: string, args: unknown = {}, authorization?: string) => rpc('tools/call', { name, arguments: args }, authorization);
  const ok = async (name: string, args?: unknown) => {
    const reply = await call(name, args);
    assert.ok(reply.result && !reply.result.isError, `${name}: ${JSON.stringify(reply)}`);
    return JSON.parse(reply.result.content[0].text);
  };
  const rejected = async (name: string, args: unknown, pattern: RegExp, authorization?: string) => {
    const reply = await call(name, args, authorization);
    assert.equal(reply.result?.isError, true, `${name}: ${JSON.stringify(reply)}`);
    assert.match(reply.result.content[0].text, pattern);
  };

  const repo = join(dir, 'projects', 'example');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo });
  await ok('update_settings', { paused: true });
  const projectId = (await ok('create_project', { name: 'Example', repo_path: repo, definition: { purpose: 'Test' } })).id;
  const required = { project_id: projectId, desired_behavior: 'Works', unacceptable_behavior: 'Breaks' };

  await t.test('every API operation has a tool or a documented exclusion, and docs list every tool', () => {
    const spec = parse(readFileSync(new URL('../../contract/openapi.yaml', import.meta.url), 'utf8'));
    const excluded = /^\/api\/(login\/|events$)|^\/mcp$/;
    const operations = Object.entries<any>(spec.paths).filter(([path]) => !excluded.test(path))
      .flatMap(([path, item]) => ['get', 'post', 'put', 'patch', 'delete'].filter(m => item[m]).map(m => `${m} ${path}`));
    const covered = new Set([...mcpTools.values()].flatMap(tool => tool.routes));
    // Contract path parameter names differ between path groups; compare shapes.
    const shape = (route: string) => route.replace(/\{[^}]+\}/g, '{}');
    assert.deepEqual(operations.map(shape).filter(route => !new Set([...covered].map(shape)).has(route)), []);
    const docs = readFileSync(new URL('../../docs/mcp.md', import.meta.url), 'utf8');
    for (const [name, tool] of mcpTools) {
      assert.ok(docs.includes(`| \`${name}\` | ${tool.admin ? 'admin' : 'open'} |`), `docs/mcp.md: ${name}`);
    }
  });

  await t.test('sensitive tools are denied without a verifiable admin token', async () => {
    for (const [name, tool] of mcpTools) {
      if (tool.admin) await rejected(name, {}, /Admin scope required/, 'Bearer wrong');
    }
    delete process.env.DARKFAB_MCP_ADMIN_TOKEN;
    await rejected('update_settings', { paused: false }, /Admin scope required/);
    process.env.DARKFAB_MCP_ADMIN_TOKEN = token;
    assert.equal((await ok('get_settings')).paused, true);
  });

  await t.test('child processes do not inherit the admin token', async () => {
    const result = await command(process.execPath, ['-p', 'String(process.env.DARKFAB_MCP_ADMIN_TOKEN)'], dir);
    assert.equal(result.stdout.trim(), 'undefined');
  });

  await t.test('project and ticket workflow with API guards', async () => {
    await ok('update_project', { id: projectId, name: 'Renamed' });
    const project = await ok('get_project', { id: projectId });
    assert.deepEqual([project.name, project.definition.purpose], ['Renamed', 'Test']);
    const first = (await ok('create_ticket', { ...required, title: 'First', acceptance: 'Done well' })).id;
    const second = (await ok('create_ticket', { ...required, title: 'Second' })).id;
    await ok('update_ticket', { id: first, title: 'Changed' });
    let ticket = await ok('get_ticket', { id: first });
    assert.deepEqual([ticket.title, ticket.acceptance, ticket.revision], ['Changed', 'Done well', 2]);
    await ok('add_comment', { id: first, body: 'Note' });
    await ok('link_tickets', { id: first, ticket_id: second });
    await ok('unlink_tickets', { id: first, ticket_id: second });
    await ok('set_ticket_dependencies', { id: second, ids: [first] });
    await rejected('set_ticket_dependencies', { id: first, ids: [second] }, /cycle/);
    await ok('set_ticket_assignee', { id: first, kind: 'human' });
    await rejected('answer_ticket', { id: first, body: 'Answer' }, /not resumable/);
    assert.equal((await ok('get_ticket', { id: first })).comments.length, 1);
    await ok('approve_ticket', { id: first });
    await rejected('approve_ticket', { id: first }, /Only draft tickets/);
    await rejected('move_ticket', { id: first, status: 'done' }, /verification and merge/);
    await ok('pause_ticket', { id: first });
    await ok('answer_ticket', { id: first, body: 'Answer' });
    ticket = await ok('get_ticket', { id: first });
    assert.deepEqual([ticket.flag, ticket.comments.at(-1).body], ['', 'Answer']);
    assert.equal((await ok('bulk_move_tickets', { project_id: projectId, ids: [second], status: 'todo' })).counts.moved, 1);
    const partial = await call('bulk_move_tickets', { project_id: projectId, ids: [second, 999], status: 'draft' });
    assert.equal(partial.result.isError, true);
    assert.equal(JSON.parse(partial.result.content[0].text).counts.failed, 1);
    run("UPDATE tickets SET status='done' WHERE id=?", second);
    await rejected('update_ticket', { id: second, title: 'No' }, /Merged ticket/);
    await rejected('delete_ticket', { id: 999, confirm: true }, /Ticket not found/);
    assert.equal((await call('delete_ticket', { id: second })).error.code, -32602);
    await ok('delete_ticket', { id: second, confirm: true });
  });

  await t.test('job, profile and provider tools', async () => {
    const jobId = (await ok('create_schedule', { title: 'Nightly', instructions: 'Check', utc_time: '02:00' })).id;
    await ok('update_schedule', { id: jobId, title: 'Weekly' });
    await ok('set_schedule_enabled', { id: jobId, enabled: false });
    const job = (await ok('list_schedules'))[0];
    assert.deepEqual([job.title, job.utc_time, job.enabled], ['Weekly', '02:00', 0]);
    await rejected('run_schedule', { id: jobId }, /paused/);
    await rejected('create_schedule', { title: 'x', instructions: 'y', utc_time: '02:00', scope: 'project' }, /Project required/);
    await rejected('cancel_run', { id: 999, confirm: true }, /not active/);
    await ok('update_profile', { name: 'Ada' });
    assert.equal((await ok('get_profile')).name, 'Ada');
  });

  await t.test('credentials are redacted and protocol errors use JSON-RPC codes', async () => {
    const secret = `ghp_${'a'.repeat(36)}`;
    const id = (await ok('create_ticket', { ...required, title: 'Secrets', description: `${secret} https://user:pw@host/x API_KEY=abc123` })).id;
    const ticket = await ok('get_ticket', { id });
    assert.equal(ticket.description, '[redacted] https://[redacted]@host/x API_KEY=[redacted]');
    assert.equal((await call('nope')).error.code, -32602);
    assert.equal((await rpc('nope')).error.code, -32601);
    assert.equal((await call('get_ticket', { id: 'x' })).error.code, -32602);
  });
});
