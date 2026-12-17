// Processes and health checks of the MCP tools installed in the image.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { connect } from 'node:net';
import { createInterface } from 'node:readline';
import type { Tool } from './tool-definitions.ts';

export type ToolRuntime = {
  installed: (tool: Tool) => boolean;
  /** Starts what the tool needs, then initialize, tools/list and the smoke call. Returns the number of tools. */
  check: (tool: Tool) => Promise<number>;
  stop: (tool: Tool) => void;
};

// Tool processes run agent-supplied code, so they get none of the manager's environment.
const toolEnv = () => ({ PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin', HOME: '/tmp', LANG: 'C.UTF-8' });

type Managed = { child: ChildProcess; log: string; exited?: string; ready: boolean; stopping: boolean };
const running = new Map<string, Managed>();
const restarts = new Map<string, number[]>();

const listening = (port: number) => new Promise<boolean>(resolve => {
  const socket = connect(port, '127.0.0.1');
  socket.once('connect', () => { socket.destroy(); resolve(true); });
  socket.once('error', () => resolve(false));
});

export async function startProcess(tool: Tool, timeout = 60000) {
  const spec = tool.stdio?.process;
  if (!spec) return;
  let managed = running.get(tool.id);
  if (!managed || managed.exited !== undefined) {
    if (await listening(spec.port)) throw Error(`Port ${spec.port} is already used by another process`);
    const child = spawn(spec.command, spec.args, { cwd: '/tmp', env: toolEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    const started: Managed = managed = { child, log: '', ready: false, stopping: false };
    running.set(tool.id, started);
    const keep = (data: Buffer) => { started.log = (started.log + data).slice(-500); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', error => { started.exited = String(error); });
    child.on('exit', (code, signal) => {
      started.exited = `exit ${signal || code}`;
      if (started.stopping || !started.ready) return;
      // A crash after a successful start is repaired at once, but not in an endless loop.
      const recent = (restarts.get(tool.id) || []).filter(time => Date.now() - time < 600000);
      restarts.set(tool.id, [...recent, Date.now()]);
      if (recent.length < 3) void startProcess(tool).catch(() => {});
    });
  }
  const end = Date.now() + timeout;
  while (managed.exited === undefined && Date.now() < end) {
    if (await listening(spec.port)) { managed.ready = true; return; }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  const reason = managed.exited ?? 'timed out';
  stopProcess(tool);
  throw Error(`${tool.name} did not start (${reason}): ${managed.log.trim()}`);
}

export function stopProcess(tool: Tool) {
  const managed = running.get(tool.id);
  if (!managed) return;
  managed.stopping = true;
  managed.child.kill('SIGKILL');
  running.delete(tool.id);
}
process.on('exit', () => { for (const { child } of running.values()) child.kill('SIGKILL'); });

/** Speaks MCP over stdio to a fresh server: initialize, tools/list and one harmless call. */
export async function probeStdio(command: string, args: string[], smoke: { name: string; arguments: unknown }, timeout = 45000): Promise<number> {
  const child = spawn(command, args, { cwd: '/tmp', env: toolEnv(), stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  let log = '', failure: Error | undefined;
  const fail = (reason: string) => {
    failure ??= Error(`${reason}${log.trim() ? `: ${log.trim()}` : ''}`);
    for (const waiting of pending.values()) waiting.reject(failure);
  };
  child.stderr.on('data', data => { log = (log + data).slice(-500); });
  child.stdin.on('error', () => {});
  child.on('error', error => fail(`The MCP server cannot start (${error.message})`));
  child.on('close', code => fail(`The MCP server stopped (exit ${code})`));
  createInterface({ input: child.stdout }).on('line', line => {
    let message: any;
    try { message = JSON.parse(line); } catch { return; }
    const waiting = pending.get(message.id);
    if (!waiting || message.method) return;
    if (message.error) waiting.reject(Error(message.error.message || 'MCP error'));
    else waiting.resolve(message.result);
  });
  const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const call = (id: number, method: string, params: unknown) => new Promise<any>((resolve, reject) => {
    if (failure) return reject(failure);
    pending.set(id, { resolve, reject });
    send({ id, method, params });
  });
  const timer = setTimeout(() => fail('The MCP server did not answer in time'), timeout);
  try {
    await call(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'darkfab-check', version: '1.0' } });
    send({ method: 'notifications/initialized' });
    const tools: any[] = (await call(2, 'tools/list', {})).tools || [];
    if (!tools.some(tool => tool.name === smoke.name)) throw Error(`The MCP server does not offer ${smoke.name}`);
    const result = await call(3, 'tools/call', smoke);
    const text = String(result.content?.find((item: any) => item.type === 'text')?.text ?? '');
    // blender-mcp reports failures as ordinary text starting with "Error".
    if (result.isError || /^Error\b/.test(text)) throw Error(`${smoke.name} failed: ${text.slice(0, 500)}`);
    return tools.length;
  } finally {
    clearTimeout(timer);
    // The whole group: the server may have started a browser.
    try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* already gone */ }
  }
}

export const toolRuntime: ToolRuntime = {
  installed: tool => tool.stdio?.requires.every(path => existsSync(path)) ?? true,
  async check(tool) {
    await startProcess(tool);
    return probeStdio(tool.stdio!.command, [], tool.stdio!.smoke);
  },
  stop: stopProcess,
};
