// Keeps contract/openapi.yaml and the Fastify server in sync.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { parse } from 'yaml';

const spec = parse(readFileSync(new URL('../../contract/openapi.yaml', import.meta.url), 'utf8'));
const dir = mkdtempSync(join(tmpdir(), 'darkfab-contract-'));
Object.assign(process.env, { DATA_DIR: join(dir, 'data'), PROJECT_ROOT: join(dir, 'projects'), NODE_ENV: 'test' });
mkdirSync(process.env.PROJECT_ROOT!, { recursive: true });
const { app, routes } = await import('./app.ts');
after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

const operations = Object.entries<any>(spec.paths).flatMap(([path, item]) =>
  METHODS.filter(method => item[method]).map(method => ({ path, method, operation: item[method] })));

// The server names path parameters per route; the contract names them once per path.
const normalize = (path: string) => path.replace(/\{[^}]+\}|:[A-Za-z]+/g, '{}');

test('every route of the server is in the contract and vice versa', () => {
  const documented = new Set(operations.map(o => `${o.method.toUpperCase()} ${normalize(o.path)}`));
  const served = new Set(routes.filter(r => /\s\/(api|mcp)\b/.test(r)).map(r => r.replace(/\s(\S+)$/, (_, path) => ' ' + normalize(path))));
  assert.deepEqual([...documented].filter(r => !served.has(r)), [], 'in the contract but not served');
  assert.deepEqual([...served].filter(r => !documented.has(r)), [], 'served but missing from contract/openapi.yaml');
});

test('responses of the running server match the contract', async () => {
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  const check = (schema: string, value: unknown) => {
    const validate = ajv.compile({ $ref: `#/components/schemas/${schema}`, components: spec.components });
    assert.ok(validate(value), `${schema}: ${ajv.errorsText(validate.errors)}\n${JSON.stringify(value, null, 2).slice(0, 800)}`);
  };
  const call = async (method: string, url: string, payload?: unknown) => {
    const response = await app.inject({ method: method as any, url, payload: payload as any });
    return { status: response.statusCode, json: response.body ? response.json() : undefined };
  };

  const repo = join(dir, 'projects', 'example');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo });

  const project = await call('POST', '/api/projects', { name: 'Example', repo_path: repo, definition: { purpose: 'Test' } });
  assert.equal(project.status, 201);
  const agent = await call('POST', '/api/agents', { name: 'Worker', provider: 'codex', roles: ['implement'], model: 'm' });
  const ticket = await call('POST', '/api/tickets', {
    project_id: project.json.id, title: 'T', desired_behavior: 'works', unacceptable_behavior: 'breaks',
    check_config: { testCommand: 'true', http: [{ url: 'http://x', method: 'GET', expectedStatus: 200 }] }
  });
  assert.equal(ticket.status, 201);
  const job = await call('POST', '/api/jobs', { project_id: project.json.id, title: 'J', instructions: 'Do', utc_time: '03:00' });
  assert.equal(job.status, 201);
  await call('POST', `/api/tickets/${ticket.json.id}/comments`, { body: 'hello' });
  await call('POST', '/api/roles/catalog', { key: 'docs', name: 'Docs' });

  check('State', (await call('GET', '/api/state')).json);
  check('TicketDetail', (await call('GET', `/api/tickets/${ticket.json.id}`)).json);
  check('Inspection', (await call('GET', `/api/inspect?path=${encodeURIComponent(repo)}`)).json);
  check('InstructionSnapshot', (await call('GET', `/api/tickets/${ticket.json.id}/instructions/implement`)).json);
  const failure = await call('GET', '/api/tickets/9999');
  assert.equal(failure.status, 404);
  check('Error', failure.json);

  await call('POST', `/api/tickets/${ticket.json.id}/approve`);
  const state = (await call('GET', '/api/state')).json;
  assert.equal(state.tickets.find((t: any) => t.id === ticket.json.id).status, 'ready_check');
  assert.ok(agent.json.id && job.json.id);
});

test('provider usage matches the contract', async () => {
  const response = await app.inject({ method: 'GET', url: '/api/providers/ollama/usage' });
  const validate = new Ajv2020({ strict: false, validateFormats: false }).compile({ $ref: '#/components/schemas/ProviderUsage', components: spec.components });
  assert.ok(validate(response.json()), JSON.stringify(validate.errors));
  assert.equal((await app.inject({ method: 'GET', url: '/api/providers/nope/usage' })).statusCode, 404);
});
