import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const dir = mkdtempSync(join(tmpdir(), 'darkfab-publish-')), bin = join(dir, 'bin'), projects = join(dir, 'projects'), hub = join(dir, 'hub');
for (const path of [bin, projects, join(hub, 'me')]) mkdirSync(path, { recursive: true });
Object.assign(process.env, {
  DATA_DIR: join(dir, 'data'), PROJECT_ROOT: projects, NODE_ENV: 'test', PATH: `${bin}:${process.env.PATH}`, FAKE_HUB: hub,
  // GitHub URLs resolve to bare repositories in the fake hub.
  GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${hub}/.insteadOf`, GIT_CONFIG_VALUE_0: 'https://github.com/'
});
writeFileSync(join(bin, 'gh'), `#!/usr/bin/env node
const fs=require('fs'),cp=require('child_process'),args=process.argv.slice(2),path=process.env.FAKE_HUB+'/'+args[2]+'.git';
if(args[0]==='api')console.log('me');
else if(args[1]==='view')process.exit(fs.existsSync(path)?0:1);
else if(args[1]==='create'){fs.appendFileSync(process.env.FAKE_HUB+'/created',args.slice(2).join(' ')+'\\n');cp.execFileSync('git',['init','--bare',path],{stdio:'ignore'});
  if(args[2].endsWith('/rejected'))fs.writeFileSync(path+'/hooks/pre-receive','#!/bin/sh\\necho push refused >&2\\nexit 1\\n',{mode:0o755});}
else process.exit(1);
`);
chmodSync(join(bin, 'gh'), 0o755);

const { app } = await import('./app.ts');
const { row } = await import('./db.ts');
after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
function commit(repo: string, file: string, content: string) {
  mkdirSync(join(repo, file, '..'), { recursive: true });
  writeFileSync(join(repo, file), content);
  git(repo, 'add', '-f', file);
  git(repo, '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-m', file);
}
async function project(name: string) {
  const repo = join(projects, name);
  mkdirSync(repo);
  git(repo, 'init', '-b', 'master');
  commit(repo, 'README.md', 'hello\n');
  const response = await app.inject({ method: 'POST', url: '/api/projects', payload: { name, repo_path: repo, definition: { purpose: 'x' } } });
  return { repo, id: response.json().id as number };
}
const preview = async (id: number) => (await app.inject({ method: 'GET', url: `/api/projects/${id}/publish` })).json();
const publish = (id: number, name: string, commitId: string) =>
  app.inject({ method: 'POST', url: `/api/projects/${id}/publish`, payload: { name, visibility: 'private', commit: commitId } });

test('publishes the current branch, links the repository and keeps the checkout when edited', async () => {
  const { repo, id } = await project('My App');
  mkdirSync(join(repo, '.darkfab'));
  writeFileSync(join(repo, '.darkfab', 'project.json'), '{}');
  writeFileSync(join(repo, 'notes.txt'), 'untracked');
  const view = await preview(id);
  assert.deepEqual([view.owner, view.suggestedName, view.branch, view.files, view.uncommitted, view.blockers],
    ['me', 'My-App', 'master', ['README.md'], ['notes.txt'], []]);
  const response = await publish(id, 'My-App', view.commit);
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json(), { repo: 'me/My-App', url: 'https://github.com/me/My-App' });
  assert.equal(git(join(hub, 'me', 'My-App.git'), 'rev-parse', 'master'), view.commit);
  assert.equal(git(join(hub, 'me', 'My-App.git'), 'ls-tree', '-r', '--name-only', 'master'), 'README.md');
  assert.match(readFileSync(join(hub, 'created'), 'utf8'), /me\/My-App --private/);
  assert.match(readFileSync(join(repo, '.git', 'config'), 'utf8'), /https:\/\/github\.com\/me\/My-App\.git/);
  const saved = row('SELECT * FROM projects WHERE id=?', id)!;
  assert.deepEqual([saved.github_repo, saved.target_branch, saved.repo_path], ['me/My-App', 'master', repo]);

  const edit = await app.inject({ method: 'PUT', url: `/api/projects/${id}`, payload: { ...saved, definition: { purpose: 'changed' } } });
  assert.equal(edit.statusCode, 200, edit.body);
  assert.equal(row('SELECT repo_path FROM projects WHERE id=?', id)!.repo_path, repo);
  assert.equal(readFileSync(join(repo, '.darkfab', 'project.json'), 'utf8'), '{}');
  assert.equal((await publish(id, 'again', view.commit)).statusCode, 409);
});

test('refuses existing repositories, stale previews and invalid names', async () => {
  const { repo, id } = await project('taken');
  git(dir, 'init', '--bare', join(hub, 'me', 'taken.git'));
  const view = await preview(id);
  const existing = await publish(id, 'taken', view.commit);
  assert.equal(existing.statusCode, 409);
  assert.match(existing.json().error, /already exists/);
  assert.equal((await publish(id, '..', view.commit)).statusCode, 400);
  commit(repo, 'more.txt', 'x');
  assert.match((await publish(id, 'fresh', view.commit)).json().error, /changed since the preview/);
  assert.ok(!existsSync(join(hub, 'me', 'fresh.git')));
});

test('a failed push leaves the project local and usable', async () => {
  const { repo, id } = await project('rejected');
  const view = await preview(id);
  const response = await publish(id, 'rejected', view.commit);
  assert.equal(response.statusCode, 502);
  assert.match(response.json().error, /push refused[\s\S]*not linked/);
  assert.equal(row('SELECT github_repo FROM projects WHERE id=?', id)!.github_repo, '');
  assert.equal(git(repo, 'remote'), '');
  assert.equal(git(repo, 'rev-parse', 'HEAD'), view.commit);
});

test('blocks internal state and credentials anywhere in the history', async () => {
  const { repo, id } = await project('secrets');
  commit(repo, '.darkfab/project.json', '{}');
  commit(repo, '.env', 'A=1');
  commit(repo, '.env.example', 'A=');
  commit(repo, 'config.txt', `token=ghp_${'a'.repeat(36)}\n`);
  commit(repo, 'key.txt', '-----BEGIN RSA PRIVATE KEY-----\n');
  git(repo, 'rm', '-q', '.env', 'config.txt');
  git(repo, '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-m', 'remove');
  const view = await preview(id);
  const blockers = view.blockers.join('\n');
  assert.match(blockers, /internal files.*\.darkfab\/project\.json/);
  assert.match(blockers, /hold credentials.*: \.env\./);
  assert.match(blockers, /tokens or private keys.*config\.txt/);
  assert.match(blockers, /tokens or private keys.*key\.txt/);
  assert.equal((await publish(id, 'secrets', view.commit)).statusCode, 409);
  assert.ok(!existsSync(join(hub, 'me', 'secrets.git')));
});

test('blocks committed cloud credentials by file name and by content', async () => {
  const { repo, id } = await project('cloud');
  // Assembled at run time so that no secret-shaped text is stored in this repository.
  const value = 'aB3/'.repeat(10);
  commit(repo, '.aws/credentials', `[default]\naws_secret_access_key = ${value}\n`);
  commit(repo, 'deploy/settings.ini', `AWS_SECRET_ACCESS_KEY=${value}\n`);
  commit(repo, 'app.json', `{"clientSecret": "${value}"}\n`);
  commit(repo, 'ops/.kube/config', 'apiVersion: v1\n');
  commit(repo, 'prod.env', 'A=1\n');
  const view = await preview(id);
  const [files, contents] = view.blockers;
  for (const file of ['.aws/credentials', 'ops/.kube/config', 'prod.env']) assert.ok(files.includes(file), file);
  for (const file of ['.aws/credentials', 'deploy/settings.ini', 'app.json']) assert.ok(contents.includes(file), file);
  assert.equal((await publish(id, 'cloud', view.commit)).statusCode, 409);
  assert.ok(!existsSync(join(hub, 'me', 'cloud.git')));
});

test('blocks tokens in commit messages and allows ordinary references to secrets', async () => {
  const { repo, id } = await project('references');
  commit(repo, 'src/credentials.ts', 'const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;\n');
  commit(repo, 'ci.yml', 'aws_secret_access_key: ${{ secrets.AWS_SECRET_ACCESS_KEY }}\n');
  commit(repo, '.aws/credentials.example', 'aws_secret_access_key = <your key>\n');
  assert.deepEqual((await preview(id)).blockers, []);
  git(repo, '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '--allow-empty', '-m', `use ghp_${'b'.repeat(36)}`);
  assert.match((await preview(id)).blockers.join(), /messages of commits/);
});

test('blocks committed database passwords by file name and by content', async () => {
  const { repo, id } = await project('database');
  // Assembled at run time so that no password-shaped text is stored in this repository.
  const value = ['hunter', '2x'].join('');
  commit(repo, 'config/database.yml', `production:\n  password: ${value}\n`);
  const found = ['docker-compose.yml', 'app.properties', 'settings.py', 'config.json', 'notes.md'];
  commit(repo, found[0], `environment:\n  - POSTGRES_PASSWORD=${value}\n`);
  commit(repo, found[1], `spring.datasource.password=${value} # main\n`);
  commit(repo, found[2], `DB = {'PASSWORD': '${value}'}\n`);
  commit(repo, found[3], `{"dbPassword": "${value}"}\n`);
  commit(repo, found[4], `postgres://app:${value}@db:5432/app\n`);
  git(repo, 'rm', '-q', found[0]);
  git(repo, '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-m', 'remove');
  const view = await preview(id);
  const [files, passwords] = view.blockers;
  assert.match(files, /hold credentials.*config\/database\.yml/);
  for (const file of ['config/database.yml', ...found]) assert.ok(passwords.includes(file), file);
  assert.equal((await publish(id, 'database', view.commit)).statusCode, 409);
  assert.ok(!existsSync(join(hub, 'me', 'database.git')));
});

test('blocks committed API keys and other generic secrets', async () => {
  const { repo, id } = await project('api-keys');
  // Assembled at run time so that no secret-shaped text is stored in this repository.
  const value = ['q8Rk2', 'mZ7pLw4Tn'].join('');
  const files: Record<string, string> = {
    'settings.json': `{"api_key": "${value}"}\n`,
    'client.ts': `const stripeApiKey: string = '${value}';\n`,
    'settings.py': `SECRET_KEY = '${value}'\n`,
    'service.yml': `auth_token: ${value}\n`,
    'app.properties': `app.client.secret=${value}\n`,
    'map.php': `$config['access_token'] = '${value}';\n`,
    'request.sh': `curl -H "Authorization: Bearer ${value}${value}" https://example.invalid\n`,
    'web.config': `<add value="Server=db;Password=${value};" />\n`,
    'pom.xml': `<password>${value}</password>\n`,
    'remote.txt': `https://deploy:${value}@example.invalid/app.git\n`
  };
  for (const [file, content] of Object.entries(files)) commit(repo, file, content);
  // The blocker lists ten files by name.
  const view = await preview(id);
  for (const file of Object.keys(files)) assert.ok(view.blockers.join('\n').includes(file), file);
  assert.equal((await publish(id, 'api-keys', view.commit)).statusCode, 409);
  assert.ok(!existsSync(join(hub, 'me', 'api-keys.git')));
});

test('allows key and token fields that hold no literal secret', async () => {
  const { repo, id } = await project('no-keys');
  commit(repo, 'api.ts', "const apiKey = process.env.API_KEY;\nconst TOKEN = 'access_token';\nconst headers = { apiKey: 'X-API-KEY', token: '' };\nlet token: string;\nconst key = 'darkfab-project-id';\n");
  commit(repo, 'ci.yml', 'api_key: ${{ secrets.API_KEY }}\ntoken: <your token>\nsecretName: my-tls-secret\nsecrets: inherit\nid-token: write\n');
  commit(repo, 'package.json', '{"dependencies": {"js-tokens": "^4.0.0", "csrf-token": "^1.0.0-beta.1"}}\n');
  commit(repo, 'docs.md', 'Send `Authorization: Bearer <token>`.\n');
  assert.deepEqual((await preview(id)).blockers, []);
});

test('allows password fields that hold no literal password', async () => {
  const { repo, id } = await project('no-passwords');
  commit(repo, 'login.ts', "const password = req.body.password;\nconst user = { password: '', kind: 'password' };\nif (password === 'abc') {}\n");
  commit(repo, 'compose.yml', 'POSTGRES_PASSWORD: ${DB_PASSWORD}\npassword: <%= ENV["DB"] %>\npassword: null\nPOSTGRES_PASSWORD_FILE: /run/secrets/db\n');
  commit(repo, 'README.md', 'Set postgres://user:<password>@host/db\n');
  assert.deepEqual((await preview(id)).blockers, []);
});
