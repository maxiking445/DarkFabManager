import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
const { managedRepoPath, refreshManagedBase } = await import('./repositories.ts');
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

test('a submitted definition merges with the saved brief and updates the repository file', async () => {
  const repo_path = repository('saved');
  const file = join(repo_path, '.darkfab', 'project.json');
  mkdirSync(join(repo_path, '.darkfab'), { recursive: true });
  writeFileSync(file, JSON.stringify({ definition: { purpose: 'Saved purpose', workerLimit: 5, requiredChecks: ['verify'], custom: 1 } }));
  const created = await call('POST', '/api/projects', {
    name: 'Saved', repo_path, definition: { purpose: '', requiredChecks: [], notes: 'New', launch: { format: 'cli' } }
  });
  const expected = async (notes: string, format: string) => {
    for (const definition of [await brief(created.json.id), JSON.parse(readFileSync(file, 'utf8')).definition]) {
      assert.deepEqual([definition.purpose, definition.workerLimit, definition.requiredChecks, definition.custom, definition.notes, definition.launch.format],
        ['Saved purpose', 5, ['verify'], 1, notes, format]);
    }
  };
  await expected('New', 'cli');
  await call('PUT', `/api/projects/${created.json.id}`, { name: 'Saved', repo_path, definition: { notes: '', launch: { format: 'web' } } });
  await expected('', 'web');
});

test('edited drafts follow a changed target and deleted deliverables are recreated', async () => {
  const repo_path = repository('edited');
  const created = await call('POST', '/api/projects', { name: 'Edited', repo_path, definition: { launch: { format: 'desktop' } } });
  const id = created.json.id;
  const save = (launch: Record<string, unknown>) => call('PUT', `/api/projects/${id}`, { name: 'Edited', repo_path, definition: { launch } });
  const [ticket] = tickets(id);
  const edit = await call('PUT', `/api/tickets/${ticket.id}`, {
    title: ticket.title, description: `${ticket.description}\n\nMy extra step`, desired_behavior: ticket.desired_behavior,
    unacceptable_behavior: ticket.unacceptable_behavior, acceptance: ticket.acceptance, instructions: ticket.instructions
  });
  assert.equal(edit.status, 200);
  assert.ok(tickets(id)[0].revision > 1);

  await save({ format: 'desktop', platform: 'windows' });
  let [changed] = tickets(id);
  assert.match(changed.description, /^Limitation: A build for windows/);
  for (const field of ['description', 'acceptance', 'unacceptable_behavior']) {
    assert.ok(changed[field].includes(`windows ${runtime.architecture}`), field);
  }
  assert.match(changed.description, /My extra step/);
  assert.equal((await call('POST', `/api/tickets/${ticket.id}/approve`)).status, 409);

  await save({ format: 'desktop', platform: 'linux' });
  [changed] = tickets(id);
  assert.doesNotMatch(changed.description + changed.acceptance + changed.instructions, /windows|Limitation|launch-limitation/i);
  assert.match(changed.description, /My extra step/);

  assert.equal((await call('DELETE', `/api/tickets/${ticket.id}`)).status, 200);
  assert.equal(tickets(id).length, 0);
  await save({ format: 'desktop', platform: 'linux' });
  await save({ format: 'desktop', platform: 'linux' });
  assert.equal(tickets(id).length, 1);
});

test('rewriting a deliverable ticket does not lift the unsupported-target block', async () => {
  const repo_path = repository('bypass');
  const launch = { format: 'desktop', platform: 'windows' };
  const created = await call('POST', '/api/projects', { name: 'Bypass', repo_path, definition: { launch } });
  const id = created.json.id;
  const save = (definition: Record<string, unknown>) => call('PUT', `/api/projects/${id}`, { name: 'Bypass', repo_path, definition });
  const [ticket] = tickets(id);
  const rewrite = () => call('PUT', `/api/tickets/${ticket.id}`, {
    title: 'Renamed', description: 'Mine', desired_behavior: 'Mine', unacceptable_behavior: 'Mine', acceptance: '', instructions: 'Mine'
  });
  const blocked = async () => {
    assert.equal((await call('POST', `/api/tickets/${ticket.id}/approve`)).status, 409);
    assert.equal((await call('POST', `/api/tickets/${ticket.id}/move`, { status: 'todo' })).status, 400);
    const bulk = await call('POST', `/api/projects/${id}/tickets/move`, { ids: [ticket.id], status: 'ready_check' });
    assert.equal(bulk.json.failed.length, 1);
  };
  assert.equal((await rewrite()).status, 200);
  await blocked();

  // The renamed ticket is still recognised, and switching formats does not release it.
  await save({ launch });
  assert.equal(tickets(id).length, 1);
  await save({ launch: { format: 'web' } });
  await blocked();

  await save({ launch: { format: 'desktop', platform: 'linux' } });
  assert.equal(tickets(id).length, 2);
  assert.match(tickets(id)[0].description, /Mine/);
  assert.equal((await call('POST', `/api/tickets/${ticket.id}/approve`)).status, 200);
});

test('a managed GitHub clone gets the launch written to its project file and keeps it on update', async () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd, stdio: 'pipe' }).toString();
  const seed = repository('seed');
  mkdirSync(join(seed, '.darkfab'));
  writeFileSync(join(seed, '.darkfab', 'project.json'), JSON.stringify({ definition: { purpose: 'Tracked purpose' } }));
  git(seed, 'add', '-A');
  git(seed, 'commit', '-m', 'brief');
  const clone = managedRepoPath('owner/demo');
  git(dir, 'clone', seed, clone);
  const file = join(clone, '.darkfab', 'project.json');
  const saved = () => JSON.parse(readFileSync(file, 'utf8')).definition;

  const project = { name: 'Managed', github_repo: 'owner/demo', repo_path: clone };
  const created = await call('POST', '/api/projects', { ...project, definition: { launch: { format: 'cli' } } });
  assert.equal(created.status, 201);
  assert.deepEqual([saved().purpose, saved().launch.format], ['Tracked purpose', 'cli']);
  assert.equal((await call('PUT', `/api/projects/${created.json.id}`, { ...project, definition: { launch: { format: 'web' } } })).status, 200);
  assert.deepEqual([saved().purpose, saved().launch.format], ['Tracked purpose', 'web']);

  writeFileSync(join(seed, '.darkfab', 'project.json'), JSON.stringify({ definition: { purpose: 'Upstream' } }));
  git(seed, 'commit', '-am', 'upstream change');
  await refreshManagedBase('owner/demo', 'main', clone);
  assert.equal(git(clone, 'rev-parse', 'HEAD'), git(seed, 'rev-parse', 'HEAD'));
  assert.equal(saved().launch.format, 'web');
});
