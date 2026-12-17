import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

test('MCP manages the agent and role profiles used by the UI and REST API', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-profile-tools-'));
  process.env.DATA_DIR = dir;
  process.env.PROJECT_ROOT = dir;
  process.env.NODE_ENV = 'test';
  const token = 'test-admin-token-0123456789';
  process.env.DARKFAB_MCP_ADMIN_TOKEN = token;
  const { app } = await import('./index.ts');
  const { db } = await import('./db.ts');
  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  let nextRequestId = 0;
  async function rpc(method: string, params = {}) {
    const id = ++nextRequestId;
    const response = await app.inject({ method: 'POST', url: '/mcp', headers: { authorization: `Bearer ${token}` }, payload: { jsonrpc: '2.0', id, method, params } });
    assert.equal(response.statusCode, 200);
    const message = response.json();
    assert.equal(message.id, id);
    assert.equal(message.jsonrpc, '2.0');
    return message;
  }

  const call = (name: string, args?: unknown) => rpc('tools/call', { name, arguments: args });
  async function success(name: string, args?: unknown) {
    const reply = await call(name, args);
    assert.equal(reply.error, undefined, JSON.stringify(reply));
    assert.equal(reply.result.isError, undefined, JSON.stringify(reply));
    assert.equal(reply.result.content[0].type, 'text');
    return JSON.parse(reply.result.content[0].text);
  }

  async function toolError(name: string, args: unknown, pattern: RegExp) {
    const reply = await call(name, args);
    assert.equal(reply.result.isError, true, JSON.stringify(reply));
    assert.match(reply.result.content[0].text, pattern);
  }

  async function invalid(name: string, args: unknown, pattern: RegExp) {
    const reply = await call(name, args);
    assert.equal(reply.result, undefined);
    assert.equal(reply.error.code, -32602);
    assert.match(reply.error.message, pattern);
  }

  const state = async () => (await app.inject('/api/state')).json();
  execFileSync('git', ['init', '-b', 'main', dir]);
  const project = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'Example', repo_path: dir } });
  assert.equal(project.statusCode, 201);
  const projectId = project.json().id;

  await t.test('discovery advertises all operations and their accepted inputs', async () => {
    const reply = await rpc('tools/list');
    const tools = Object.fromEntries(reply.result.tools.map((tool: any) => [tool.name, tool.inputSchema]));
    const required = {
      list_agents: [], get_agent: ['id'], create_agent: ['name', 'provider'], update_agent: ['id'], delete_agent: ['id', 'confirm'],
      list_roles: [], get_role: ['key'], create_role: ['name', 'key'], update_role: ['key'], delete_role: ['key', 'confirm'],
    };
    for (const [name, keys] of Object.entries(required)) {
      assert.equal(tools[name].type, 'object');
      assert.equal(tools[name].additionalProperties, false);
      assert.deepEqual((tools[name].required ?? []).sort(), keys.sort());
    }
    assert.equal(tools.get_agent.properties.id.type, 'integer');
    assert.equal(tools.get_agent.properties.id.exclusiveMinimum, 0);
    assert.equal(tools.get_role.properties.key.type, 'string');
    assert.equal(tools.create_agent.properties.roles.items.type, 'string');
    assert.deepEqual(tools.update_agent.properties.provider.enum, ['', 'codex', 'claude', 'ollama']);
    assert.equal(tools.update_agent.properties.role, undefined);
    assert.equal(tools.update_role.properties.project_id.type, 'integer');
    for (const tool of ['list_projects', 'list_tickets', 'create_ticket', 'create_schedule']) assert.ok(tools[tool]);
  });

  await t.test('role and agent changes appear on fresh UI state requests', async () => {
    const { key } = await success('create_role', { key: ' Release Writer ', name: 'Release notes', instructions: 'Draft notes' });
    assert.equal(key, 'release-writer');
    assert.ok((await success('list_roles')).some((role: any) => role.key === key));
    assert.equal((await state()).roles.find((role: any) => role.role === key).instructions, 'Draft notes');

    assert.deepEqual(await success('update_role', { key, name: 'Release editor', icon: 'pen', instructions: 'Edit notes' }), { key });
    await success('update_role', { key, project_id: projectId, instructions: 'Use this project template' });
    assert.deepEqual(await success('get_role', { key }), {
      key, name: 'Release editor', icon: 'pen', instructions: 'Edit notes',
      project_overrides: [{ project_id: projectId, instructions: 'Use this project template' }],
    });
    let uiState = await state();
    assert.deepEqual(uiState.roleCatalog.find((role: any) => role.key === key), { key, name: 'Release editor', icon: 'pen' });
    assert.equal(uiState.roles.find((role: any) => role.role === key && role.project_id === projectId).instructions, 'Use this project template');

    const { id } = await success('create_agent', {
      name: ' Editor ', provider: 'codex', model: 'writer-model', roles: ['implement', key, key],
      permissions: { codexApproval: 'never' }, enabled: false,
    });
    assert.ok(Number.isSafeInteger(id));
    const agent = await success('get_agent', { id });
    assert.deepEqual(agent.roles, ['implement', key]);
    assert.equal(agent.name, 'Editor');
    assert.equal(agent.enabled, false);
    assert.equal(agent.role, undefined);
    assert.deepEqual((await success('list_agents')).find((entry: any) => entry.id === id), agent);
    uiState = await state();
    assert.deepEqual(uiState.agents.find((entry: any) => entry.id === id).roles, ['implement', key]);

    await toolError('delete_role', { key, confirm: true }, new RegExp(`assigned to agent ${id}`));
    const restBlocked = await app.inject({ method: 'DELETE', url: `/api/roles/catalog/${key}` });
    assert.equal(restBlocked.statusCode, 409);
    assert.equal((await success('get_role', { key })).project_overrides.length, 1);

    assert.deepEqual(await success('update_agent', { id, name: 'Lead editor', roles: [] }), { id });
    uiState = await state();
    const edited = uiState.agents.find((entry: any) => entry.id === id);
    assert.equal(edited.name, 'Lead editor');
    assert.deepEqual(edited.roles, []);
    assert.equal(edited.model, 'writer-model');
    assert.equal(edited.enabled, false);
    assert.deepEqual(edited.permissions, { codexApproval: 'never' });
    assert.equal((await success('get_agent', { id })).instructions, undefined);

    assert.deepEqual(await success('delete_agent', { id, confirm: true }), { id });
    assert.deepEqual(await success('delete_role', { key, confirm: true }), { key });
    uiState = await state();
    assert.ok(!uiState.agents.some((entry: any) => entry.id === id));
    assert.ok(!uiState.roleCatalog.some((role: any) => role.key === key));
    assert.ok(!uiState.roles.some((role: any) => role.role === key));
    await toolError('get_agent', { id }, /Agent .* not found/);
    await toolError('get_role', { key }, /Role .* not found/);
    const replacement = await success('create_agent', { name: 'Replacement', provider: '' });
    assert.ok(replacement.id > id);
  });

  await t.test('invalid inputs, unknown IDs and duplicate roles are reported as errors', async () => {
    await invalid('create_agent', { name: '  ', provider: 'codex' }, /name/);
    await invalid('create_agent', { name: 'Worker', provider: 'codex', role: 'test' }, /Unrecognized key.*role/);
    await invalid('get_agent', { id: '1' }, /id/);
    await invalid('list_roles', null, /expected object/);
    await invalid('update_role', { key: 'test', project_id: -1 }, /project_id/);
    await toolError('update_agent', { id: 9999, name: 'Worker' }, /Agent 9999 not found/);
    await toolError('delete_agent', { id: 9999, confirm: true }, /Agent 9999 not found/);
    await toolError('create_agent', { name: 'Worker', provider: 'codex', roles: ['missing'] }, /Role "missing" not found/);
    await toolError('update_role', { key: 'missing', name: 'New name' }, /Role "missing" not found/);
    await toolError('delete_role', { key: 'missing', confirm: true }, /Role "missing" not found/);
    await toolError('update_role', { key: 'test', project_id: 9999, instructions: 'New' }, /Project 9999 not found/);
    await toolError('delete_role', { key: 'test', confirm: true }, /built-in workflow role/);
    await toolError('create_role', { key: 'TEST', name: 'Duplicate' }, /already exists/);
  });

  await t.test('agents named in ticket assignments, reviewer chains or schedules cannot be deleted', async () => {
    const agents = await Promise.all(['Implementer', 'Reviewer', 'Scheduler'].map(async name => {
      const response = await app.inject({ method: 'POST', url: '/api/agents', payload: { name, provider: 'codex' } });
      assert.equal(response.statusCode, 201);
      return response.json().id;
    }));
    const [implementer, reviewer, scheduler] = agents;
    const ticket = await app.inject({
      method: 'POST', url: '/api/tickets',
      payload: {
        project_id: projectId, title: 'Workflow', desired_behavior: 'Use assigned agents', unacceptable_behavior: 'Lose workflow assignments',
        agent_assignments: { implement: implementer }, review_agents: [reviewer],
      },
    });
    assert.equal(ticket.statusCode, 201);
    const schedule = await app.inject({
      method: 'POST', url: '/api/jobs',
      payload: { scope: 'global', agent_id: scheduler, title: 'Run check', instructions: 'Check the workflow', utc_time: '00:00', enabled: false },
    });
    assert.equal(schedule.statusCode, 201);
    const ticketReference = new RegExp(`referenced by ticket DF-${ticket.json().id}`);
    await toolError('delete_agent', { id: implementer, confirm: true }, ticketReference);
    await toolError('delete_agent', { id: reviewer, confirm: true }, ticketReference);
    await toolError('delete_agent', { id: scheduler, confirm: true }, new RegExp(`referenced by schedule ${schedule.json().id}`));
    const restBlocked = await app.inject({ method: 'DELETE', url: `/api/agents/${scheduler}` });
    assert.equal(restBlocked.statusCode, 409);
    for (const id of agents) assert.equal((await success('get_agent', { id })).id, id);
  });
});

test('legacy agent IDs and edits survive migration, and deleted IDs stay retired after restart', t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-agent-migration-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = new DatabaseSync(join(dir, 'manager.sqlite'));
  db.exec(`CREATE TABLE agent_profiles (id INTEGER PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL,
    provider TEXT NOT NULL, model TEXT NOT NULL, avatar TEXT NOT NULL);
    INSERT INTO agent_profiles VALUES (2,'Number Eight','implement','codex','custom-model','rabbit'),
      (9,'Retired','test','claude','custom-model','fox');`);
  db.close();

  const boot = (script: string) => execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    env: { ...process.env, DATA_DIR: dir }, encoding: 'utf8',
  });
  const first = boot(`
    import { getAgent, deleteAgent } from './src/profiles.ts';
    console.log(JSON.stringify(getAgent(2)));
    deleteAgent(9);
  `);
  const migrated = JSON.parse(first);
  assert.equal(migrated.id, 2);
  assert.deepEqual(migrated.roles, ['implement']);
  assert.equal(migrated.model, 'custom-model');
  assert.equal(migrated.avatar, 'rabbit');

  const second = boot(`
    import { createAgent, listAgents } from './src/profiles.ts';
    console.log(JSON.stringify(listAgents().map(agent => agent.id)));
    console.log(createAgent({ name: 'Replacement', provider: 'codex' }).id);
  `);
  const [present, nextId] = second.trim().split('\n');
  assert.deepEqual(JSON.parse(present), [2]);
  assert.ok(Number(nextId) > 9);
});
