import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const dir = mkdtempSync(join(tmpdir(), 'darkfab-tools-'));
Object.assign(process.env, { DATA_DIR: join(dir, 'data'), PROJECT_ROOT: join(dir, 'projects'), NODE_ENV: 'test' });
const { db } = await import('./db.ts');
const { blockedServers, findTool, mcpUrl, savedSwitch, toolActive } = await import('./tool-catalog.ts');
const { applyAllTools, discoverTools, listTools, setToolSwitch } = await import('./tool-links.ts');
const { disabledToolArgs } = await import('./agents.ts');
const { app } = await import('./app.ts');
after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => db.exec('DELETE FROM tool_links; DELETE FROM tool_registrations'));

const URL_ = 'http://127.0.0.1:3000/mcp';
const tool = findTool('darkfab')!;
type Entry = { url: string; enabled?: boolean; authorized?: boolean };
const HEADER = 'Authorization: Bearer ${DARKFAB_MCP_TOKEN}';

/** Fake provider CLIs that keep their registrations like the real ones do. */
function fake(initial: Partial<Record<string, Entry>> = {}, options: { missing?: string[]; connected?: boolean; tools?: string[]; failAdd?: boolean } = {}) {
  const registered: Partial<Record<string, Entry>> = { ...initial };
  const calls: string[] = [];
  const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
  const fail = (stderr: string) => ({ code: 1, stdout: '', stderr });
  const deps = {
    env: {} as NodeJS.ProcessEnv,
    inDocker: true,
    discover: async () => options.tools ?? ['list_projects'],
    execute: async (bin: string, args: string[]) => {
      calls.push(`${bin} ${args.join(' ')}`);
      if (options.missing?.includes(bin)) throw Error(`spawn ${bin} ENOENT`);
      if (args[0] === '--version') return ok('1.0');
      const entry = registered[bin];
      if (args[1] === 'get') {
        if (!entry) return fail(bin === 'codex' ? "Error: No MCP server named 'darkfab-manager' found." : 'No MCP server named "darkfab-manager".');
        return ok(bin === 'codex'
          ? JSON.stringify({ enabled: entry.enabled ?? true, transport: { url: entry.url, bearer_token_env_var: entry.authorized === false ? null : 'DARKFAB_MCP_TOKEN' } })
          : `darkfab-manager:\n  Status: ${options.connected === false ? '✘ Failed to connect' : '✔ Connected'}\n  URL: ${entry.url}\n${entry.authorized === false ? '' : `  Headers:\n    ${HEADER}\n`}`);
      }
      if (args[1] === 'remove') { delete registered[bin]; return ok(); }
      if (options.failAdd) return fail('permission denied');
      registered[bin] = { url: args.find(arg => arg.startsWith('http://'))!, authorized: args.includes(bin === 'codex' ? 'DARKFAB_MCP_TOKEN' : HEADER) };
      return ok();
    },
  };
  return { deps: deps as any, registered, calls };
}
const link = (view: any, provider: string) => view.providers.find((item: any) => item.provider === provider);
const current = async (deps: any, provider: string) => link((await listTools(deps))[0], provider);

test('startup enables DarkFab for Codex and Claude by default and verifies it', async () => {
  const cli = fake();
  await applyAllTools(cli.deps);
  assert.deepEqual([cli.registered.codex?.url, cli.registered.claude?.url], [URL_, URL_]);
  const [view] = await listTools(cli.deps);
  assert.equal(view.enabled, true);
  assert.equal(link(view, 'codex').state, 'configured');
  assert.equal(link(view, 'claude').state, 'configured');
  for (const provider of ['ollama', 'github']) {
    assert.equal(link(view, provider).state, 'unsupported');
    assert.equal(link(view, provider).supported, false);
  }
});

test('a disabled link removes only its registration and stays disabled after a restart', async () => {
  const cli = fake();
  await applyAllTools(cli.deps);
  const view = await setToolSwitch(tool, 'codex', false, cli.deps);
  assert.equal(link(view, 'codex').state, 'disabled');
  assert.equal(cli.registered.codex, undefined);
  assert.equal(cli.registered.claude?.url, URL_);
  cli.calls.length = 0;
  await applyAllTools(cli.deps);
  assert.equal(cli.registered.codex, undefined);
  assert.equal(savedSwitch('darkfab', 'codex'), false);
  assert.ok(!cli.calls.some(call => call.startsWith('codex mcp add')));
});

test('the global switch overrides the links without forgetting them', async () => {
  const cli = fake();
  await setToolSwitch(tool, 'claude', false, cli.deps);
  await setToolSwitch(tool, '', false, cli.deps);
  await applyAllTools(cli.deps);
  assert.deepEqual(cli.registered, {});
  await setToolSwitch(tool, '', true, cli.deps);
  assert.equal(cli.registered.codex?.url, URL_);
  assert.equal(cli.registered.claude, undefined);
});

test('existing opt-outs and registrations DarkFab does not manage are preserved', async () => {
  const cli = fake({ codex: { url: URL_, enabled: false }, claude: { url: 'http://elsewhere/mcp' } });
  await applyAllTools(cli.deps);
  assert.equal(savedSwitch('darkfab', 'codex'), false);
  assert.equal(cli.registered.claude?.url, 'http://elsewhere/mcp');
  assert.equal((await current(cli.deps, 'claude')).state, 'failed');
  await setToolSwitch(tool, 'claude', false, cli.deps);
  assert.equal(cli.registered.claude?.url, 'http://elsewhere/mcp');
});

test('another local registration is never treated as managed', async () => {
  for (const url of ['http://127.0.0.1:4000/mcp', 'http://localhost:3000/mcp', URL_]) {
    db.exec('DELETE FROM tool_links; DELETE FROM tool_registrations');
    const cli = fake({ codex: { url }, claude: { url } });
    await applyAllTools(cli.deps);
    await setToolSwitch(tool, '', false, cli.deps);
    assert.deepEqual([cli.registered.codex?.url, cli.registered.claude?.url], [url, url]);
    assert.ok(!cli.calls.some(call => / mcp (add|remove) /.test(call)));
  }
});

test('an unrecorded registration at the own address is verified but never removed or adopted', async () => {
  const cli = fake({ codex: { url: URL_ }, claude: { url: URL_ } });
  await applyAllTools(cli.deps);
  assert.equal((await current(cli.deps, 'claude')).state, 'configured');
  const view = await setToolSwitch(tool, 'claude', false, cli.deps);
  assert.match(link(view, 'claude').message, /does not manage/);
  assert.equal(cli.registered.claude?.url, URL_);
  assert.ok(!cli.calls.some(call => / mcp (add|remove) /.test(call)));
});

test('a registration DarkFab wrote is still recognised after the port changed', async () => {
  const cli = fake();
  await applyAllTools(cli.deps);
  cli.deps.env = { PORT: '4000' };
  await applyAllTools(cli.deps);
  assert.equal(cli.registered.codex?.url, mcpUrl({ PORT: '4000' }));
  cli.deps.env = { PORT: '5000' };
  await setToolSwitch(tool, 'codex', false, cli.deps);
  assert.equal(cli.registered.codex, undefined);
});

test('outside Docker no provider CLI is run and the link is not reported as configured', async () => {
  const cli = fake({ codex: { url: URL_ } });
  cli.deps.inDocker = false;
  await applyAllTools(cli.deps);
  await setToolSwitch(tool, 'claude', false, cli.deps);
  const [view] = await listTools(cli.deps);
  assert.equal(link(view, 'codex').state, 'unverified');
  assert.equal(link(view, 'claude').state, 'disabled');
  assert.deepEqual(cli.calls, []);
  assert.equal(cli.registered.codex?.url, URL_);
  assert.equal(savedSwitch('darkfab', 'codex'), undefined);
});

test('a link is configured only with a connected registration and discovered tools', async () => {
  const missing = fake({}, { missing: ['codex'] });
  await applyAllTools(missing.deps);
  assert.equal((await current(missing.deps, 'codex')).state, 'unverified');
  for (const options of [{ connected: false }, { tools: [] }]) {
    const cli = fake({ claude: { url: URL_ } }, options);
    assert.equal((await current(cli.deps, 'claude')).state, 'failed');
  }
  const unreachable = fake({ codex: { url: URL_ } });
  unreachable.deps.discover = async () => { throw Error('ECONNREFUSED'); };
  assert.match((await current(unreachable.deps, 'codex')).message, /ECONNREFUSED/);
  const rejected = await setToolSwitch(tool, 'codex', true, fake({}, { failAdd: true }).deps);
  assert.equal(link(rejected, 'codex').state, 'failed');
  assert.match(link(rejected, 'codex').message, /permission denied/);
});

test('runs of a provider without the link are blocked from the tool', async () => {
  assert.deepEqual(blockedServers('claude'), []);
  await setToolSwitch(tool, '', false, fake().deps);
  assert.equal(toolActive('darkfab', 'codex'), false);
  assert.deepEqual(disabledToolArgs('claude', blockedServers('claude'), {}), ['--disallowedTools', 'mcp__darkfab-manager']);
  assert.deepEqual(disabledToolArgs('codex', blockedServers('codex'), {}), ['--config', `mcp_servers.darkfab-manager={url="${URL_}",enabled=false}`]);
  assert.equal(toolActive('darkfab', 'ollama'), false);
});

test('the API rejects unknown tools, unsupported providers and invalid values', async () => {
  const put = async (url: string, payload: object) => (await app.inject({ method: 'PUT', url, payload })).statusCode;
  assert.equal(await put('/api/tools/blender', { enabled: true }), 404);
  assert.equal(await put('/api/tools/darkfab/providers/ollama', { enabled: true }), 400);
  assert.equal(await put('/api/tools/darkfab/providers/codex', { enabled: 'yes' }), 400);
});

test('saved switches are read by a new process', async () => {
  await setToolSwitch(tool, 'claude', false, fake().deps);
  const seen = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
    "const {toolActive}=await import('./src/tool-catalog.ts');console.log(toolActive('darkfab','claude'),toolActive('darkfab','codex'))"],
    { cwd: new URL('..', import.meta.url), env: process.env, encoding: 'utf8' });
  assert.equal(seen.trim().split('\n').at(-1), 'false true');
});

// Layout printed by `claude mcp get` (Claude Code 2.1.347).
const claudeGet = (status: string) => [
  'darkfab-manager:', '  Scope: User config (available in all your projects)', `  Status: ${status}`,
  '  Type: http', `  URL: ${URL_}`, '  Headers:', `    ${HEADER}`, '', 'To remove this server, run: claude mcp remove darkfab-manager -s user', '',
].join('\n');

test('the multiline output of the Claude CLI is parsed', async () => {
  for (const [status, state] of [['✔ Connected', 'configured'], ['✘ Failed to connect', 'failed']]) {
    const cli = fake({ claude: { url: URL_ } });
    const execute = cli.deps.execute;
    cli.deps.execute = async (bin: string, args: string[]) => bin === 'claude' && args[1] === 'get'
      ? { code: 0, stdout: claudeGet(status), stderr: '' } : execute(bin, args);
    assert.equal((await current(cli.deps, 'claude')).state, state);
  }
});

test('registrations reference the client token, and one without it is not reported as configured', async () => {
  const cli = fake();
  await applyAllTools(cli.deps);
  assert.deepEqual([cli.registered.codex?.authorized, cli.registered.claude?.authorized], [true, true]);
  assert.ok(cli.calls.some(call => call.endsWith('--bearer-token-env-var DARKFAB_MCP_TOKEN')));
  assert.ok(cli.calls.some(call => call.endsWith(`--header ${HEADER}`)));

  // A registration DarkFab wrote without the token is replaced.
  cli.registered.codex!.authorized = cli.registered.claude!.authorized = false;
  for (const provider of ['codex', 'claude']) assert.match((await current(cli.deps, provider)).message, /without the access token/);
  await applyAllTools(cli.deps);
  assert.deepEqual([cli.registered.codex?.authorized, cli.registered.claude?.authorized], [true, true]);

  // One it did not write is left alone and reported.
  db.exec('DELETE FROM tool_registrations');
  cli.registered.codex!.authorized = false;
  await applyAllTools(cli.deps);
  assert.equal(cli.registered.codex?.authorized, false);
  assert.equal((await current(cli.deps, 'codex')).state, 'failed');
});

test('tool discovery authenticates against the MCP endpoint', async () => {
  process.env.DARKFAB_MCP_TOKEN = 'test-client-token-0123456789';
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  assert.ok((await discoverTools(`${address}/mcp`)).includes('list_projects'));
  await assert.rejects(discoverTools(`${address}/mcp`, 'wrong-token-0123456789'), /Authentication required/);
});
