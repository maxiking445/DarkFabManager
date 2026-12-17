// Applies the persisted tool links to the CLI configuration of the agents DarkFab starts, and verifies it.
// Provider configurations are only read or changed inside Docker, where HOME belongs to DarkFab.
import { existsSync } from 'node:fs';
import { command, type Result } from './process.ts';
import { redact } from './redact.ts';
import {
  MCP_PROVIDERS, TOOL_CATALOG, TOOL_PROVIDERS, isMcpProvider, mcpUrl, profileNames, savedSwitch, saveSwitch, seedSwitch,
  toolActive, switchedOn, ownedUrl, saveOwnedUrl, forgetOwnedUrl, type McpProvider, type Tool,
} from './tool-catalog.ts';
import { toolRuntime, type ToolRuntime } from './tool-runtime.ts';

export type LinkState = 'configured' | 'unverified' | 'failed' | 'disabled' | 'unsupported';
type Status = { state: LinkState; message: string };
export type ToolDeps = { execute: typeof command; discover: (url: string) => Promise<string[]>; env: NodeJS.ProcessEnv; inDocker: boolean; runtime: ToolRuntime };
type Health = { state: 'healthy' | 'failed' | 'unverified'; message: string };

/** MCP handshake and tool discovery against the registered URL. */
export async function discoverTools(url: string): Promise<string[]> {
  const call = async (id: number, method: string, params: unknown) => {
    const response = await fetch(url, {
      method: 'POST', signal: AbortSignal.timeout(5000),
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    const body = await response.json() as any;
    if (!response.ok || !body.result) throw Error(body.error?.message || `HTTP ${response.status}`);
    return body.result;
  };
  await call(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'darkfab-check', version: '1.0' } });
  return ((await call(2, 'tools/list', {})).tools || []).map((tool: any) => String(tool.name));
}

const defaultDeps = (): ToolDeps => ({ execute: command, discover: discoverTools, env: process.env, inDocker: existsSync('/.dockerenv'), runtime: toolRuntime });

type Registration =
  | { kind: 'absent' }
  | { kind: 'unreadable'; error: string }
  | { kind: 'present'; url: string /* or the command of a stdio server */; enabled: boolean; connected: boolean; detail: string };

const cli = (deps: ToolDeps, provider: McpProvider, args: string[]) =>
  deps.execute(provider, args, process.cwd(), 30000, undefined, undefined, undefined, deps.env);
const output = (result: Result) => redact((result.stderr || result.stdout).trim()).slice(-500);
const scope = (provider: McpProvider) => provider === 'claude' ? ['--scope', 'user'] : [];

async function installed(deps: ToolDeps, provider: McpProvider) {
  try { return (await cli(deps, provider, ['--version'])).code === 0; } catch { return false; }
}

/** The effective registration as the provider CLI itself reports it. */
async function registration(deps: ToolDeps, provider: McpProvider, tool: Tool): Promise<Registration> {
  const result = await cli(deps, provider, ['mcp', 'get', tool.server, ...(provider === 'codex' ? ['--json'] : [])]);
  if (result.code !== 0) {
    return /no mcp server (named|found)/i.test(result.stderr + result.stdout)
      ? { kind: 'absent' } : { kind: 'unreadable', error: output(result) || `exit code ${result.code}` };
  }
  if (provider === 'codex') {
    try {
      const saved = JSON.parse(result.stdout);
      return { kind: 'present', url: saved.transport?.url || saved.transport?.command || '', enabled: saved.enabled !== false, connected: true, detail: '' };
    } catch { return { kind: 'unreadable', error: 'Codex returned an unreadable configuration' }; }
  }
  const field = (name: string) => new RegExp(`^\\s*${name}:\\s*(.+)$`, 'm').exec(result.stdout)?.[1].trim() || '';
  const status = field('Status');
  // Claude does not try servers from an untrusted folder. DarkFab's own handshake decides then.
  return { kind: 'present', url: field('URL') || field('Command'), enabled: true, connected: /not checked/i.test(status) || (/\bconnected\b/i.test(status) && !/fail|not /i.test(status)), detail: status };
}

/** What a registration of this tool points to. */
const target = (deps: ToolDeps, tool: Tool) => tool.stdio?.command ?? mcpUrl(deps.env);

/**
 * Ownership of the registration with the tool's server name: only that DarkFab recorded writing exactly this URL.
 * The URL alone proves nothing, not even this app's own endpoint.
 */
const managed = (tool: Tool, provider: McpProvider, url: string) =>
  url === ownedUrl(tool.id, provider);
const foreign = (tool: Tool, url: string) => `A "${tool.server}" registration that DarkFab does not manage (${redact(url) || 'no URL'}) was left unchanged.`;

/** Whether the server of an installed tool really works. */
async function health(deps: ToolDeps, tool: Tool): Promise<Health> {
  if (!deps.inDocker) return { state: 'unverified', message: 'Tools are installed and started only inside Docker.' };
  if (!deps.runtime.installed(tool)) return { state: 'failed', message: 'Not installed in this image. Rebuild the image; Blender needs an x86-64 build.' };
  try {
    const count = await deps.runtime.check(tool);
    return { state: 'healthy', message: `The MCP server started: ${count} tools discovered and ${tool.stdio!.smoke.name} succeeded.` };
  } catch (error) {
    return { state: 'failed', message: `Setup failed: ${redact(String(error))}` };
  }
}

/** Read-only check of one link. "configured" requires the registration and a working server. */
async function inspect(deps: ToolDeps, tool: Tool, provider: McpProvider, server: () => Promise<Health>): Promise<Status> {
  const active = toolActive(tool.id, provider);
  if (!deps.inDocker) {
    return active ? { state: 'unverified', message: 'DarkFab is not running in Docker, so it does not read or change provider configurations.' }
      : { state: 'disabled', message: 'Agents do not use this tool.' };
  }
  try {
    if (!await installed(deps, provider)) {
      return active ? { state: 'unverified', message: `The ${provider} CLI is not available, so the registration cannot be checked.` }
        : { state: 'disabled', message: 'Agents do not use this tool.' };
    }
    const found = await registration(deps, provider, tool);
    if (found.kind === 'unreadable') return { state: 'unverified', message: `Could not read the ${provider} configuration: ${found.error}` };
    const url = target(deps, tool);
    if (!active) {
      if (found.kind === 'absent') return { state: 'disabled', message: 'Not registered. Agents do not use this tool.' };
      if (!managed(tool, provider, found.url)) return { state: 'disabled', message: foreign(tool, found.url) };
      return { state: 'failed', message: 'Disabled, but the registration could not be removed. Use "Apply again".' };
    }
    if (tool.stdio && !deps.runtime.installed(tool)) return { state: 'failed', message: (await server()).message };
    if (found.kind === 'absent') return { state: 'failed', message: 'Not registered. Use "Apply again".' };
    if (found.url !== url) return { state: 'failed', message: managed(tool, provider, found.url) ? `Registered with an outdated address (${found.url}). Use "Apply again".` : foreign(tool, found.url) };
    if (!found.enabled) return { state: 'failed', message: 'The registration is disabled in the provider configuration.' };
    if (!found.connected) return { state: 'failed', message: `${provider} cannot connect to the tool: ${redact(found.detail) || 'unknown status'}` };
    if (tool.stdio) {
      const checked = await server();
      return checked.state === 'healthy' ? { state: 'configured', message: `Registered and verified. ${checked.message}` }
        : { state: 'failed', message: checked.message };
    }
    const tools = await deps.discover(url);
    if (!tools.length) return { state: 'failed', message: 'The MCP server offers no tools.' };
    return { state: 'configured', message: `Registered and verified: ${tools.length} tools discovered.` };
  } catch (error) {
    return { state: 'failed', message: `Verification failed: ${redact(String(error))}` };
  }
}

/** Makes the provider configuration match the persisted link. Unmanaged registrations are never touched. */
async function reconcile(deps: ToolDeps, tool: Tool, provider: McpProvider) {
  if (!deps.inDocker || !await installed(deps, provider)) return;
  const found = await registration(deps, provider, tool);
  // An opt-out made in the provider configuration before DarkFab stored link settings is kept.
  if (tool.builtIn && savedSwitch(tool.id, provider) === undefined) seedSwitch(tool.id, provider, !(found.kind === 'present' && !found.enabled));
  if (found.kind === 'unreadable') return;
  if (found.kind === 'present' && !managed(tool, provider, found.url)) {
    forgetOwnedUrl(tool.id, provider);
    return;
  }
  const active = toolActive(tool.id, provider) && (!tool.stdio || deps.runtime.installed(tool)), url = target(deps, tool);
  if (active && found.kind === 'present' && found.url === url && found.enabled) {
    saveOwnedUrl(tool.id, provider, url);
    return;
  }
  if (found.kind === 'present') {
    const removed = await cli(deps, provider, ['mcp', 'remove', ...scope(provider), tool.server]);
    if (removed.code !== 0) throw Error(output(removed) || 'Could not remove the MCP registration');
  }
  forgetOwnedUrl(tool.id, provider);
  if (!active) return;
  const added = await cli(deps, provider, provider === 'claude'
    ? ['mcp', 'add', ...scope(provider), ...(tool.stdio ? [tool.server, '--', url] : ['--transport', 'http', tool.server, url])]
    : ['mcp', 'add', tool.server, ...(tool.stdio ? ['--', url] : ['--url', url])]);
  if (added.code !== 0) throw Error(output(added) || 'MCP registration failed');
  saveOwnedUrl(tool.id, provider, url);
}

// CLI configuration files are rewritten as a whole, so changes and checks run one after another.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work);
  queue = next.catch(() => {});
  return next;
}

async function apply(deps: ToolDeps, tool: Tool, providers: readonly McpProvider[]) {
  const errors = new Map<McpProvider, string>();
  for (const provider of providers) {
    try { await reconcile(deps, tool, provider); }
    catch (error) { errors.set(provider, redact(String(error))); }
  }
  return errors;
}

async function view(deps: ToolDeps, tool: Tool, errors = new Map<McpProvider, string>()) {
  const providers = [], enabled = switchedOn(tool.id);
  // One check per view, shared by both links.
  let checked: Promise<Health> | undefined;
  const server = () => checked ??= health(deps, tool);
  const toolHealth = tool.stdio && enabled ? await server() : undefined;
  for (const provider of TOOL_PROVIDERS) {
    const profiles = profileNames(provider);
    if (!isMcpProvider(provider)) {
      providers.push({ provider, supported: false, enabled: false, state: 'unsupported' as LinkState, message: 'This provider does not support MCP in DarkFab.', profiles });
      continue;
    }
    const status = await inspect(deps, tool, provider, server), error = errors.get(provider);
    providers.push({
      provider, supported: true, enabled: switchedOn(tool.id, provider), profiles,
      ...(error && status.state !== 'configured' ? { state: 'failed' as LinkState, message: error } : status),
    });
  }
  // Without a linked provider nobody needs the process. The installed files stay.
  if (tool.stdio && deps.inDocker && !MCP_PROVIDERS.some(provider => toolActive(tool.id, provider))) deps.runtime.stop(tool);
  return {
    id: tool.id, name: tool.name, description: tool.description, builtIn: tool.builtIn,
    installed: !tool.stdio || (deps.inDocker && deps.runtime.installed(tool)), enabled, providers,
    ...(toolHealth ? { health: toolHealth } : {}),
  };
}

/** The catalog with the verified state of every link. */
export const listTools = (deps = defaultDeps()) => serial(async () => {
  const tools = [];
  for (const tool of TOOL_CATALOG) tools.push(await view(deps, tool));
  return tools;
});

/** Saves the global switch (no provider) or one provider link, applies it at once and returns the verified result. */
export function setToolSwitch(tool: Tool, provider: McpProvider | '', enabled: boolean, deps = defaultDeps()) {
  // Saved before queueing, so that runs starting from now on already respect it.
  saveSwitch(tool.id, provider, enabled);
  return serial(async () => view(deps, tool, await apply(deps, tool, provider ? [provider] : MCP_PROVIDERS)));
}

/** Applies the persisted settings again, at startup or on request. */
export const applyTool = (tool: Tool, deps = defaultDeps()) => serial(async () => view(deps, tool, await apply(deps, tool, MCP_PROVIDERS)));

export async function applyAllTools(deps = defaultDeps()) {
  for (const tool of TOOL_CATALOG) {
    if (tool.builtIn) seedSwitch(tool.id, '');
    await applyTool(tool, deps);
    // Providers without an installed CLI get the default too. Outside Docker an opt-out cannot be read yet.
    if (tool.builtIn && deps.inDocker) for (const provider of MCP_PROVIDERS) seedSwitch(tool.id, provider);
  }
}
