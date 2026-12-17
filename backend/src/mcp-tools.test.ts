import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';

const dir = mkdtempSync(join(tmpdir(), 'darkfab-mcp-'));
const token = 'test-admin-token-0123456789';
const clientToken = 'test-client-token-0123456789';
Object.assign(process.env, { DATA_DIR: join(dir, 'data'), PROJECT_ROOT: join(dir, 'projects'), NODE_ENV: 'test', DARKFAB_MCP_ADMIN_TOKEN: token, DARKFAB_MCP_TOKEN: clientToken });
mkdirSync(process.env.PROJECT_ROOT!, { recursive: true });

test('MCP management tools', async t => {
  const { app } = await import('./app.ts');
  const { run } = await import('./db.ts');
  const { mcpTools } = await import('./services/mcp-tools.ts');
  const { command } = await import('./process.ts');
  const { ensureClientToken } = await import('./services/mcp-auth.ts');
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
    // Sign-in codes, the event stream, and the image routes (capture tokens and binary files).
    const excluded = /^\/api\/(login\/|events$|attachments(\/|$)|tickets\/\{id\}\/(screenshots$|attachments\/))|^\/mcp$/;
    const operations = Object.entries<any>(spec.paths).filter(([path]) => !excluded.test(path))
      .flatMap(([path, item]) => ['get', 'post', 'put', 'patch', 'delete'].filter(m => item[m]).map(m => `${m} ${path}`));
    const covered = new Set([...mcpTools.values()].flatMap(tool => tool.routes));
    // Contract path parameter names differ between path groups; compare shapes.
    const shape = (route: string) => route.replace(/\{[^}]+\}/g, '{}');
    assert.deepEqual(operations.map(shape).filter(route => !new Set([...covered].map(shape)).has(route)), []);
    const docs = readFileSync(new URL('../../docs/mcp.md', import.meta.url), 'utf8');
    for (const [name, tool] of mcpTools) {
      assert.ok(docs.includes(`| \`${name}\` | ${tool.admin ? 'admin' : 'client'} |`), `docs/mcp.md: ${name}`);
    }
  });

  await t.test('every MCP request without verifiable authority is denied before anything happens', async () => {
    const requests = [
      { method: 'initialize' }, { method: 'tools/list' }, { method: 'notifications/initialized' },
      ...[...mcpTools.keys()].map(name => ({ method: 'tools/call', params: { name, arguments: {} } })),
    ];
    for (const authorization of ['', 'Bearer wrong', clientToken, `Basic ${clientToken}`]) {
      for (const request of requests) {
        const reply = await app.inject({ method: 'POST', url: '/mcp', headers: { authorization }, payload: { jsonrpc: '2.0', id: 1, ...request } });
        assert.equal(reply.statusCode, 401, `${authorization} ${JSON.stringify(request)}`);
        assert.equal(reply.json().error.code, -32001);
      }
      assert.equal((await app.inject({ url: '/mcp', headers: { authorization } })).statusCode, 401);
    }
    // Without configured tokens nothing can be verified, whatever the caller sends.
    delete process.env.DARKFAB_MCP_TOKEN;
    delete process.env.DARKFAB_MCP_ADMIN_TOKEN;
    for (const authorization of [`Bearer ${clientToken}`, `Bearer ${token}`, 'Bearer ']) {
      const reply = await app.inject({ method: 'POST', url: '/mcp', headers: { authorization }, payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
      assert.equal(reply.statusCode, 401);
    }
    Object.assign(process.env, { DARKFAB_MCP_ADMIN_TOKEN: token, DARKFAB_MCP_TOKEN: clientToken });
  });

  await t.test('agents get a client token that never equals the admin token', () => {
    for (const env of [{}, { DARKFAB_MCP_TOKEN: 'short' }, { DARKFAB_MCP_TOKEN: token, DARKFAB_MCP_ADMIN_TOKEN: token }] as NodeJS.ProcessEnv[]) {
      ensureClientToken(env);
      assert.ok(env.DARKFAB_MCP_TOKEN!.length >= 32 && env.DARKFAB_MCP_TOKEN !== env.DARKFAB_MCP_ADMIN_TOKEN);
    }
    const env = { DARKFAB_MCP_TOKEN: clientToken };
    ensureClientToken(env);
    assert.equal(env.DARKFAB_MCP_TOKEN, clientToken);
  });

  await t.test('sensitive tools are denied without a verifiable admin token', async () => {
    for (const [name, tool] of mcpTools) {
      if (tool.admin) await rejected(name, {}, /Admin scope required/, `Bearer ${clientToken}`);
    }
    delete process.env.DARKFAB_MCP_ADMIN_TOKEN;
    await rejected('update_settings', { paused: false }, /Admin scope required/, `Bearer ${clientToken}`);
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
    assert.deepEqual([project.name, project.configured_settings], ['Renamed', ['purpose']]);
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

  await t.test('MCP and the HTTP API run the same services and report the same refusals', async () => {
    for (const file of ['routes/mcp.ts', 'services/mcp-tools.ts', 'services/mcp-server.ts']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      assert.doesNotMatch(source, /\.inject\(|fetch\(|db\.ts/, file);
    }
    const id = (await ok('create_ticket', { ...required, title: 'Parity' })).id;
    const cases: [string, object, 'GET' | 'POST' | 'PUT', string, object?][] = [
      ['approve_ticket', { id: 999 }, 'POST', '/api/tickets/999/approve'],
      ['resume_ticket', { id }, 'POST', `/api/tickets/${id}/resume`],
      ['move_ticket', { id, status: 'done' }, 'POST', `/api/tickets/${id}/move`, { status: 'done' }],
      ['move_ticket_to_top', { id }, 'POST', `/api/tickets/${id}/move-to-top`],
      ['add_comment', { id, body: ' ' }, 'POST', `/api/tickets/${id}/comments`, { body: ' ' }],
      ['link_tickets', { id, ticket_id: id }, 'POST', `/api/tickets/${id}/links`, { ticket_id: id }],
      ['set_ticket_assignee', { id, kind: 'agent', agent_id: 999 }, 'PUT', `/api/tickets/${id}/assignee`, { kind: 'agent', agent_id: 999 }],
      ['reorder_queue', { status: 'todo', ids: [], version: 'old' }, 'PUT', '/api/queue/todo', { ids: [], version: 'old' }],
      ['initialize_project', { id: 999 }, 'POST', '/api/projects/999/initialize'],
      ['run_schedule', { id: 999 }, 'POST', '/api/jobs/999/run'],
    ];
    for (const [name, args, method, url, payload] of cases) {
      const http = await app.inject({ method, url, payload });
      assert.ok(http.statusCode >= 400, name);
      const reply = await call(name, args);
      assert.equal(reply.result?.isError, true, `${name}: ${JSON.stringify(reply)}`);
      assert.equal(reply.result.content[0].text, http.json().error, name);
    }
  });

  await t.test('an active run guards assignments and deletion, and a non-admin comment is not a human one', async () => {
    const id = (await ok('create_ticket', { ...required, title: 'Busy' })).id;
    run("INSERT INTO runs(ticket_id,role,provider,model,status,snapshot) VALUES (?,'implement','codex','m','running','{}')", id);
    await rejected('update_ticket', { id, review_agents: [1] }, /while a run is active/);
    await rejected('set_ticket_assignee', { id, kind: 'human' }, /while a run is active/);
    await rejected('delete_ticket', { id, confirm: true }, /running ticket/);
    for (const name of ['delete_ticket', 'cancel_run']) assert.equal((await call(name, { id })).error.code, -32602, name);
    for (const [name, args] of [['delete_agent', { id: 1 }], ['delete_role', { key: 'docs' }], ['reset_role_instructions', { key: 'test' }]] as const) {
      assert.match((await call(name, args)).error.message, /confirm/, name);
    }
    run("UPDATE runs SET status='failed' WHERE ticket_id=?", id);
    await call('add_comment', { id, body: 'From an agent' }, `Bearer ${clientToken}`);
    await ok('add_comment', { id, body: 'From a person' });
    assert.deepEqual((await ok('get_ticket', { id })).comments.map((c: any) => [c.author, c.author_kind]), [['MCP client', 'system'], ['User', 'human']]);
  });

  await t.test('raw configuration, CLI output and log text are not returned', async () => {
    const hidden = 'opaque-value-no-pattern-knows';
    const id = (await ok('create_ticket', { ...required, title: 'Raw' })).id;
    const runId = Number(run("INSERT INTO runs(ticket_id,role,provider,model,status,snapshot,result) VALUES (?,'implement','codex','m','failed',?,?)",
      id, JSON.stringify({ agent: { permissions: { x: hidden } } }), JSON.stringify({ outcome: 'blocked', summary: hidden })).lastInsertRowid);
    run("INSERT INTO checks(ticket_id,run_id,kind,status,evidence) VALUES (?,?,'test','fail',?)", id, runId, hidden);
    run("INSERT INTO events(run_id,kind,message) VALUES (?,'log',?)", runId, hidden);
    run("INSERT INTO settings(key,value) VALUES ('agentPermissions',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      JSON.stringify({ claudeMode: 'auto', rawConfig: hidden }));
    for (const [name, args] of [['get_ticket', { id }], ['list_runs', {}], ['get_run', { id: runId }], ['get_run_events', { id: runId }], ['get_settings', {}]] as const) {
      assert.ok(!JSON.stringify(await ok(name, args)).includes(hidden), name);
    }
    run("UPDATE tickets SET flag='auth',wait_reason=? WHERE id=?", hidden, id);
    assert.equal((await ok('get_ticket', { id })).wait_reason, 'Technical failure; see the manager UI');
    assert.equal((await ok('get_ticket', { id })).runs[0].outcome, 'blocked');
    assert.equal((await ok('get_settings')).agentPermissions.claudeMode, 'auto');
    // External command failures quote CLI output; the client only learns that the command failed.
    const failed = await call('clone_github_repository', { repo: hidden });
    assert.equal(failed.result.isError, true);
    assert.match(failed.result.content[0].text, /external command failed/i);
    await rejected('update_settings', { paused: false }, /Admin scope/, `Bearer ${clientToken}`);
    assert.equal((await call('update_settings', { paused: 'yes' })).error.code, -32602);
  });

  await t.test('profiles and configuration are returned by allowlist, and hidden entries survive updates', async () => {
    const hidden = 'unrecognized-sensitive-value';
    const permissions = { claudeMode: 'auto', codexApproval: hidden, claudeAllowedTools: `Read,Bash(${hidden})`, rawConfig: { opaque: hidden } };
    const agentId = (await ok('create_agent', {
      name: 'Opaque', provider: 'codex', model: 'm', roles: ['implement'], permissions, instructions: hidden, capabilities: hidden,
    })).id;
    const definition = { purpose: hidden, testCommand: hidden, requiredChecks: [hidden], codeReview: true, rawConfig: hidden, scripts: { deploy: hidden }, workerLimit: hidden, roleModels: { test: { provider: 'codex', opaque: hidden } } };
    await ok('update_project', { id: projectId, definition });
    const id = (await ok('create_ticket', {
      ...required, title: 'Configured', agent_assignments: { implement: agentId },
      check_config: { testCommand: hidden, http: [{ url: hidden, credentialEnv: hidden }] }, role_models: { test: { provider: hidden, model: 'm', rawConfig: hidden } },
    })).id;

    const project = await ok('get_project', { id: projectId });
    assert.deepEqual(project.definition, { codeReview: true, roleModels: { test: { provider: 'codex' } } });
    assert.deepEqual(project.configured_settings, ['purpose', 'testCommand', 'requiredChecks']);
    const agent = await ok('get_agent', { id: agentId });
    assert.deepEqual(agent.permissions, { claudeMode: 'auto' });
    const preview = await ok('get_ticket_instructions', { id, role: 'implement' });
    assert.equal(preview.agent.id, agentId);
    assert.deepEqual([preview.ticket.check_config, preview.ticket.configured_checks], [undefined, ['testCommand', 'http']]);
    for (const response of [agent, project, preview, await ok('list_agents'), await ok('get_ticket', { id }), await ok('analyze_project', { id: projectId })]) {
      assert.ok(!JSON.stringify(response).includes(hidden), JSON.stringify(response));
    }

    // Writing back what was read keeps what was not shown.
    await ok('update_agent', { id: agentId, permissions: { claudeMode: 'manual' } });
    await ok('update_project', { id: projectId, definition: { codeReview: false } });
    await ok('update_ticket', { id, check_config: { testCommand: 'npm run check' } });
    const stored = async (url: string) => (await app.inject({ url })).json();
    const state = await stored('/api/state');
    const saved = state.agents.find((entry: any) => entry.id === agentId);
    assert.deepEqual(saved.permissions, { ...permissions, claudeMode: 'manual' });
    assert.equal(saved.instructions, hidden);
    const savedDefinition = state.projects.find((entry: any) => entry.id === projectId).definition;
    assert.deepEqual([savedDefinition.codeReview, savedDefinition.purpose, savedDefinition.rawConfig], [false, hidden, hidden]);
    assert.deepEqual((await stored(`/api/tickets/${id}`)).check_config, { testCommand: 'npm run check', http: [{ url: hidden, credentialEnv: hidden }] });
  });

  await t.test('command output and provider errors do not leave through comments, waiting reasons or the queue', async () => {
    const hidden = 'opaque-output-no-pattern-knows';
    const id = (await ok('create_ticket', { ...required, title: 'Output' })).id;
    const report = `Command: ${hidden}\nExit: 1\nfirst ${hidden}\nlast ${hidden}`;
    run("INSERT INTO checks(ticket_id,kind,status,evidence) VALUES (?,'command','fail',?)", id, report);
    const comment = (author: string, kind: string, body: string) => run('INSERT INTO comments(ticket_id,author,author_kind,body) VALUES (?,?,?,?)', id, author, kind, body);
    comment('Tester', 'agent', `Structured verification failed\n${report}`);
    comment('Tester', 'agent', `last ${hidden}\n- Which tool is missing?`);
    comment('Manager', 'system', `Human clarification needed: ${hidden}`);
    for (const flag of ['blocked', 'checks_failed', 'needs_human', 'merge_wait']) {
      run('UPDATE tickets SET flag=?,wait_reason=? WHERE id=?', flag, hidden, id);
      const ticket = await ok('get_ticket', { id });
      const preview = await ok('get_ticket_instructions', { id, role: 'implement' });
      assert.ok(!JSON.stringify([ticket, preview]).includes(hidden), JSON.stringify([ticket, preview]));
      assert.deepEqual(ticket.comments.slice(0, 2).map((c: any) => c.body),
        ['Structured verification failed\n[check output omitted]', '[check output omitted]\n- Which tool is missing?']);
    }
    run("UPDATE tickets SET flag='paused',wait_reason='Paused by user' WHERE id=?", id);
    assert.equal((await ok('get_ticket', { id })).wait_reason, 'Paused by user');

    await ok('update_settings', { paused: false, limits: { clarify: 0, implement: 0, test: 0 } });
    run("UPDATE tickets SET status='todo',flag='',wait_reason='',role_models=? WHERE id=?", JSON.stringify({ implement: { provider: 'ollama', model: 'q' } }), id);
    // Whichever agent picks the ticket up is paused with a provider error.
    run("INSERT INTO agent_cooldowns(provider,model,until,reason,attempts) SELECT provider,model,'2999-01-01T00:00:00.000Z',?,1 FROM (SELECT provider,model FROM agent_profiles UNION SELECT 'ollama','q')", hidden);
    const queue = await ok('get_queue');
    const version = queue.find((entry: any) => entry.ticket_id === id).version;
    const reordered = await ok('reorder_queue', { status: 'todo', ids: queue.filter((e: any) => e.status === 'todo').map((e: any) => e.ticket_id), version });
    assert.ok(queue.some((entry: any) => /is paused$/.test(entry.reason)), JSON.stringify(queue));
    assert.ok(!JSON.stringify([queue, reordered]).includes(hidden));
    await ok('update_settings', { paused: true });
  });

  await t.test('no tool returns instructions or other configuration, whatever its content', async () => {
    // No pattern recognises this value, so only the field allowlists can keep it out.
    const hidden = 'opaque-sensitive-value';
    const agentId = (await ok('create_agent', { name: 'Sweep', provider: 'codex', model: 'm', roles: ['implement'], instructions: hidden, capabilities: hidden, permissions: { raw: hidden } })).id;
    await ok('create_role', { key: 'sweep', name: 'Sweep', instructions: hidden });
    await ok('update_role', { key: 'sweep', project_id: projectId, instructions: hidden });
    await ok('update_role', { key: 'implement', instructions: hidden });
    await ok('update_role', { key: 'implement', project_id: projectId, instructions: hidden });
    await ok('update_project', { id: projectId, definition: { purpose: hidden, notes: hidden, raw: hidden } });
    const jobId = (await ok('create_schedule', { title: 'Sweep', instructions: hidden, utc_time: '03:00', agent_id: agentId })).id;
    const id = (await ok('create_ticket', {
      ...required, title: 'Sweep', instructions: hidden, test_instructions: hidden, required_capabilities: { implement: [hidden] },
      check_config: { testCommand: hidden }, agent_assignments: { implement: agentId },
    })).id;
    run("UPDATE tickets SET flag='capability',wait_reason=? WHERE id=?", `Assign an agent with: ${hidden}`, id);
    run("INSERT INTO runs(ticket_id,job_id,role,provider,model,status,snapshot,result,started_at) VALUES (?,?,'implement','codex','m','failed',?,?,CURRENT_TIMESTAMP)",
      id, jobId, JSON.stringify({ instructions: hidden }), JSON.stringify({ outcome: hidden, summary: hidden }));

    const responses = [
      await ok('list_schedules'), await ok('list_roles'), await ok('get_role', { key: 'sweep' }), await ok('get_role', { key: 'implement' }),
      await ok('list_agents'), await ok('get_agent', { id: agentId }), await ok('get_project', { id: projectId }), await ok('list_projects'),
      await ok('get_ticket', { id }), await ok('list_tickets'), await ok('search_tickets', { query: 'Sweep' }), await ok('list_runs'),
      await ok('get_settings'), await ok('get_queue'), await ok('get_profile'), await ok('analyze_project', { id: projectId }),
    ];
    for (const role of ['clarify', 'implement', 'test', 'review']) responses.push(await ok('get_ticket_instructions', { id, role }));
    for (const response of responses) assert.ok(!JSON.stringify(response).includes(hidden), JSON.stringify(response));
    const job = (await ok('list_schedules')).find((entry: any) => entry.id === jobId);
    assert.deepEqual([job.title, job.has_instructions, job.instructions, job.last_run.outcome], ['Sweep', true, undefined, null]);
    assert.deepEqual((await ok('get_ticket', { id })).configured_settings, ['instructions', 'test_instructions', 'required_capabilities']);

    // Partial updates keep what was not shown.
    await ok('update_schedule', { id: jobId, title: 'Swept' });
    await ok('update_ticket', { id, title: 'Swept' });
    const stored = async (url: string) => (await app.inject({ url })).json();
    assert.equal((await stored('/api/state')).jobs.find((entry: any) => entry.id === jobId).instructions, hidden);
    const ticket = await stored(`/api/tickets/${id}`);
    assert.deepEqual([ticket.instructions, ticket.test_instructions, ticket.required_capabilities], [hidden, hidden, { implement: [hidden] }]);
  });

  await t.test('arbitrary keys of stored records are not returned', async () => {
    const hidden = 'opaque-sensitive-value';
    await ok('update_settings', { limits: { [hidden]: 1, test: 1 }, providerLimits: { [hidden]: 1, codex: 2 } });
    const id = (await ok('create_ticket', {
      ...required, title: 'Keys', agent_assignments: { [hidden]: 1 }, role_models: { [hidden]: { model: 'm' } },
    })).id;
    await ok('update_project', { id: projectId, definition: { roleModels: { [hidden]: { model: 'm' } } } });
    const settings = await ok('get_settings', {});
    assert.deepEqual([settings.limits, settings.providerLimits], [{ test: 1 }, { codex: 2 }]);
    for (const response of [settings, await ok('get_ticket', { id }), await ok('get_project', { id: projectId })]) {
      assert.ok(!JSON.stringify(response).includes(hidden), JSON.stringify(response));
    }
    // What was not shown survives an update of the shown entries.
    await ok('update_settings', { limits: { test: 2 } });
    const stored = (await app.inject({ url: '/api/state' })).json();
    assert.deepEqual(stored.settings.limits, { [hidden]: 1, test: 2 });
    await ok('update_settings', { limits: {}, providerLimits: {} });
  });

  await t.test('catalog, run history and usage tools use the shared services and safe fields', async () => {
    const tools = await ok('list_tools', {});
    assert.deepEqual(tools.map((tool: any) => tool.id), ['darkfab']);
    assert.ok(tools[0].providers.every((link: any) => !('message' in link)));
    assert.equal((await ok('set_tool_enabled', { tool: 'darkfab', provider: 'codex', enabled: false })).providers[0].enabled, false);
    await ok('set_tool_enabled', { tool: 'darkfab', provider: 'codex', enabled: true });
    await rejected('set_tool_enabled', { tool: 'nope', enabled: true }, /Unknown tool/);
    await rejected('apply_tool', { tool: 'darkfab' }, /Admin scope/, `Bearer ${clientToken}`);
    const hidden = 'opaque-run-result';
    const runId = Number(run("INSERT INTO runs(ticket_id,role,provider,model,status,snapshot,result) VALUES (0,'implement','codex','m','failed','{}',?)",
      JSON.stringify({ outcome: 'blocked', summary: hidden })).lastInsertRowid);
    const history = await ok('list_run_history', { limit: 5 });
    assert.ok(history.runs.some((entry: any) => entry.id === runId));
    assert.ok(!JSON.stringify([history, await ok('get_run', { id: runId })]).includes(hidden));
    assert.equal((await ok('get_provider_usage', { provider: 'ollama' })).status, 'unavailable');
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
