import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { launchLimitation, normalizeArchitecture } from '@darkfab/contract/launch';

const dir = mkdtempSync(join(tmpdir(), 'darkfab-launch-'));
Object.assign(process.env, { DATA_DIR: join(dir, 'data'), PROJECT_ROOT: join(dir, 'projects'), NODE_ENV: 'test' });
mkdirSync(process.env.PROJECT_ROOT!, { recursive: true });
const { app } = await import('./app.ts');
const { launchRuntime } = await import('./services/launch.ts');
const { rows } = await import('./db.ts');
after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

const runtime = launchRuntime();
const call = async (method: string, url: string, payload?: unknown) => {
  const response = await app.inject({ method: method as any, url, payload: payload as any });
  return { status: response.statusCode, json: response.json() };
};
const repository = (name: string) => {
  const path = join(dir, 'projects', name);
  mkdirSync(path, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: path });
  return path;
};
const tickets = (projectId: number) => rows('SELECT * FROM tickets WHERE project_id=? ORDER BY id', projectId);
const brief = async (projectId: number) =>
  (await call('GET', '/api/state')).json.projects.find((p: any) => p.id === projectId).definition;

test('architectures are normalized and unsupported targets are explained', () => {
  assert.equal(normalizeArchitecture('x64'), 'x86_64');
  assert.equal(normalizeArchitecture('aarch64'), 'arm64');
  const linux = { platform: 'linux', architecture: 'x86_64' };
  assert.equal(launchLimitation({ format: 'desktop', platform: null, architecture: null }, linux), '');
  assert.match(launchLimitation({ format: 'desktop', platform: 'windows', architecture: null }, linux), /not supported/);
  assert.match(launchLimitation({ format: 'cli', platform: null, architecture: 'arm64' }, linux), /not supported/);
  assert.match(launchLimitation({ format: 'cli', platform: null, architecture: null }, { platform: 'darwin', architecture: 'arm64' }), /only build on Linux/);
  assert.equal(launchLimitation({ format: 'undecided', platform: 'windows', architecture: null }, linux), '');
});

test('the brief stores the choice and gets one draft deliverable ticket per selected format', async () => {
  const repo_path = repository('choices');
  const created = await call('POST', '/api/projects', { name: 'Choices', repo_path, definition: { purpose: 'Keep me', launch: { format: 'undecided' } } });
  assert.equal(created.status, 201);
  const id = created.json.id;
  assert.equal(tickets(id).length, 0);
  assert.deepEqual([(await brief(id)).launch.platform, (await brief(id)).launch.architecture], [null, null]);

  let definition = await brief(id);
  const save = async (launch: unknown) => {
    const response = await call('PUT', `/api/projects/${id}`, { name: 'Choices', repo_path, definition: { ...definition, launch } });
    assert.equal(response.status, 200);
    definition = await brief(id);
  };
  for (const format of ['desktop', 'web', 'cli', 'other']) await save({ format, notes: 'Custom wish' });
  await save({ format: 'desktop', notes: definition.launch.notes });
  await save(definition.launch);

  assert.equal(definition.purpose, 'Keep me');
  assert.equal(definition.launch.notes.split('Detected runtime:').length, 2);
  const list = tickets(id);
  assert.deepEqual(list.map(t => t.title), ['Deliver desktop executable', 'Deliver web app', 'Deliver command-line tool (CLI)', 'Deliver custom launch format']);
  for (const ticket of list) {
    assert.equal(ticket.status, 'draft');
    for (const part of ['Target:', 'Dependencies:', 'Build steps:', 'Artifact location:', 'Smoke test:']) assert.ok(ticket.description.includes(part), part);
  }
  assert.match(list[1].description, /Port: 3000.*URL:/);
  assert.match(list[2].description, /Example invocation/);
  assert.match(list[3].description, /Custom delivery criteria: Custom wish/);
  const file = JSON.parse(readFileSync(join(repo_path, '.darkfab', 'tickets', `DF-${list[0].id}.json`), 'utf8'));
  assert.match(file.instructions, /launch-deliverable:desktop/);
});

test('an unsupported target keeps the ticket in draft until the target changes', async () => {
  const repo_path = repository('windows');
  const created = await call('POST', '/api/projects', { name: 'Windows', repo_path, definition: { launch: { format: 'desktop', platform: 'windows' } } });
  assert.equal(created.status, 201);
  const id = created.json.id;
  const launch = (await brief(id)).launch;
  assert.equal(launch.platform, 'windows');
  assert.match(launch.notes, /Limitation: A build for windows/);
  const [ticket] = tickets(id);
  assert.match(ticket.description, /Limitation: A build for windows/);
  assert.match(ticket.description, new RegExp(`Target: windows ${runtime.architecture}`));

  const approval = await call('POST', `/api/tickets/${ticket.id}/approve`);
  assert.equal(approval.status, 409);
  assert.match(approval.json.error, /not supported/);
  assert.equal((await call('POST', `/api/tickets/${ticket.id}/move`, { status: 'todo' })).status, 400);
  const bulk = await call('POST', `/api/projects/${id}/tickets/move`, { ids: [ticket.id], status: 'ready_check' });
  assert.equal(bulk.json.failed.length, 1);
  assert.equal(tickets(id)[0].status, 'draft');

  await call('PUT', `/api/projects/${id}`, { name: 'Windows', repo_path, definition: { launch: { ...launch, platform: 'linux' } } });
  assert.equal(tickets(id).length, 1);
  assert.doesNotMatch(tickets(id)[0].description, /Limitation/);
  assert.equal((await call('POST', `/api/tickets/${ticket.id}/approve`)).status, 200);
});

test('an unknown launch format is rejected', async () => {
  const response = await call('POST', '/api/projects', { name: 'Bad', repo_path: repository('bad'), definition: { launch: { format: 'exe' } } });
  assert.equal(response.status, 400);
});
