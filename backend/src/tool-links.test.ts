import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const dir = mkdtempSync(join(tmpdir(), 'darkfab-tools-'));
Object.assign(process.env, { DATA_DIR: join(dir, 'data'), PROJECT_ROOT: join(dir, 'projects'), NODE_ENV: 'test' });
const { db } = await import('./db.ts');
const { blockedServers, findTool, grantedServers, mcpUrl, saveOwnedUrl, savedSwitch, toolActive } = await import('./tool-catalog.ts');
const { applyAllTools, listTools, setToolSwitch } = await import('./tool-links.ts');
const { disabledToolArgs } = await import('./agents.ts');
const { app } = await import('./app.ts');
after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => db.exec('DELETE FROM tool_links; DELETE FROM tool_registrations'));

const URL_ = 'http://127.0.0.1:3000/mcp';
const tool = findTool('darkfab')!;
type Entry = { url: string; enabled?: boolean };

/** Fake provider CLIs that keep their registrations like the real ones do. */
function fake(initial: Partial<Record<string, Entry>> = {}, options: { missing?: string[]; connected?: boolean; tools?: string[]; failAdd?: boolean } = {}) {
  const registered: Partial<Record<string, Entry>> = { ...initial };
  const calls: string[] = [];
  const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
  const fail = (stderr: string) => ({ code: 1, stdout: '', stderr });
  const deps = {
    env: {} as NodeJS.ProcessEnv,
    inDocker: true,
    // The installed tools are covered in tool-runtime.test.ts.
    runtime: { installed: () => false, check: async () => 0, stop: () => {} },
    discover: async () => options.tools ?? ['list_projects'],
    execute: async (bin: string, args: string[]) => {
      calls.push(`${bin} ${args.join(' ')}`);
      if (options.missing?.includes(bin)) throw Error(`spawn ${bin} ENOENT`);
      if (args[0] === '--version') return ok('1.0');
      const entry = registered[bin];
      if (args[1] === 'get') {
        if (!entry) return fail(bin === 'codex' ? "Error: No MCP server named 'darkfab-manager' found." : 'No MCP server named "darkfab-manager".');
        return ok(bin === 'codex'
          ? JSON.stringify({ enabled: entry.enabled ?? true, transport: { url: entry.url } })
          : `darkfab-manager:\n  Status: ${options.connected === false ? '✘ Failed to connect' : '✔ Connected'}\n  URL: ${entry.url}\n`);
      }
      if (args[1] === 'remove') { delete registered[bin]; return ok(); }
      if (options.failAdd) return fail('permission denied');
      registered[bin] = { url: args.at(-1)! };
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
  assert.equal(await put('/api/tools/unknown', { enabled: true }), 404);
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
  '  Type: http', `  URL: ${URL_}`, '', 'To remove this server, run: claude mcp remove darkfab-manager -s user', '',
].join('\n');

test('the multiline output of the Claude CLI is parsed', async () => {
  for (const [status, state] of [['✔ Connected', 'configured'], ['- Not checked (folder not trusted; run `claude` here)', 'configured'], ['✘ Failed to connect', 'failed']]) {
    const cli = fake({ claude: { url: URL_ } });
    const execute = cli.deps.execute;
    cli.deps.execute = async (bin: string, args: string[]) => bin === 'claude' && args[1] === 'get'
      ? { code: 0, stdout: claudeGet(status), stderr: '' } : execute(bin, args);
    assert.equal((await current(cli.deps, 'claude')).state, state);
  }
});

/** Provider CLIs that keep stdio registrations, with a fake runtime for the installed tools. */
function stdio(options: { installed?: boolean; error?: string } = {}) {
  const registered = new Map<string, string>(), events: string[] = [];
  const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
  const deps = {
    env: {}, inDocker: true, discover: async () => ['list_projects'],
    runtime: {
      installed: () => options.installed ?? true,
      check: async (item: any) => { events.push(`check ${item.id}`); if (options.error) throw Error(options.error); return 3; },
      stop: (item: any) => void events.push(`stop ${item.id}`),
    },
    execute: async (bin: string, args: string[]) => {
      if (args[0] === '--version') return ok('1.0');
      const name = args.find(arg => arg.startsWith('darkfab-'))!, key = `${bin} ${name}`, command = registered.get(key);
      if (args[1] === 'get') {
        if (!command) return { code: 1, stdout: '', stderr: `No MCP server named "${name}".` };
        return ok(bin === 'codex' ? JSON.stringify({ enabled: true, transport: { type: 'stdio', command } })
          : `${name}:\n  Status: ✔ Connected\n  Type: stdio\n  Command: ${command}\n  Args: \n`);
      }
      if (args[1] === 'remove') registered.delete(key); else registered.set(key, args.at(-1)!);
      return ok();
    },
  };
  return { deps: deps as any, registered, events };
}

for (const id of ['blender', 'browser']) {
  const item = findTool(id)!, command = item.stdio!.command;

  test(`${id}: opt-in, linked only to the selected provider, stopped with its last link`, async () => {
    const cli = stdio();
    await applyAllTools(cli.deps);
    assert.equal([...cli.registered.keys()].some(key => key.endsWith(item.server)), false);
    assert.equal((await listTools(cli.deps)).find(view => view.id === id)!.enabled, false);
    assert.deepEqual(blockedServers('claude'), []);

    await setToolSwitch(item, '', true, cli.deps);
    let view: any = await setToolSwitch(item, 'claude', true, cli.deps);
    assert.equal(link(view, 'claude').state, 'configured');
    assert.equal(link(view, 'codex').state, 'disabled');
    assert.equal(view.health.state, 'healthy');
    assert.equal(cli.registered.get(`claude ${item.server}`), command);
    assert.equal(cli.registered.has(`codex ${item.server}`), false);
    assert.deepEqual([grantedServers('claude'), grantedServers('codex')], [[item.server], []]);

    await setToolSwitch(item, 'codex', true, cli.deps);
    cli.events.length = 0;
    await setToolSwitch(item, 'claude', false, cli.deps);
    assert.equal(cli.registered.has(`claude ${item.server}`), false);
    assert.equal(cli.registered.get(`codex ${item.server}`), command);
    assert.ok(!cli.events.includes(`stop ${id}`));
    view = await setToolSwitch(item, 'codex', false, cli.deps);
    assert.ok(cli.events.includes(`stop ${id}`));
    assert.equal(cli.registered.has(`codex ${item.server}`), false);
  });

  test(`${id}: a server that cannot start or is not installed is never reported as working`, async () => {
    for (const options of [{ error: 'boom' }, { installed: false }]) {
      db.exec('DELETE FROM tool_links; DELETE FROM tool_registrations');
      const cli = stdio(options);
      await setToolSwitch(item, '', true, cli.deps);
      const view: any = await setToolSwitch(item, 'codex', true, cli.deps);
      assert.equal(view.health.state, 'failed');
      assert.equal(link(view, 'codex').state, 'failed');
      assert.match(link(view, 'codex').message, options.error ? /boom/ : /Not installed/);
    }
  });
}

test('a disabled tool with a leftover registration is blocked with its own command', () => {
  saveOwnedUrl('browser', 'codex', findTool('browser')!.stdio!.command);
  assert.deepEqual(disabledToolArgs('codex', blockedServers('codex'), {}),
    ['--config', 'mcp_servers.darkfab-browser={command="/opt/darkfab-tools/bin/browser-mcp",enabled=false}']);
});
