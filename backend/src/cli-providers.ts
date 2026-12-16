import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { command } from './process.ts';
import type { AgentInput, AgentOutput } from './agents.ts';

/** Gemini CLI and OpenCode share one headless runner: build args, stream JSON events, parse the final report. */
export const CLI_PROVIDERS = ['gemini', 'opencode'] as const;
export type CliProvider = typeof CLI_PROVIDERS[number];
const SECRET_VARS = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'GROQ_API_KEY', 'XAI_API_KEY', 'DEEPSEEK_API_KEY', 'MISTRAL_API_KEY'];

const READ_ONLY_POLICY = fileURLToPath(new URL('../policies/gemini-read-only.toml', import.meta.url));
// Credentials the CLIs keep on disk. An agent with a shell can print them, so they are redacted like env keys.
const CREDENTIAL_FILES = [['.gemini', 'oauth_creds.json'], ['.local', 'share', 'opencode', 'auth.json']];

function storedSecrets(home: string): string[] {
  const found: string[] = [];
  const walk = (value: unknown, key: string) => {
    if (typeof value === 'string') { if (value.length >= 8 && /key|token|access|refresh|secret/i.test(key)) found.push(value); }
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, k);
  };
  for (const parts of CREDENTIAL_FILES) {
    try { walk(JSON.parse(readFileSync(join(home, ...parts), 'utf8')), ''); } catch { /* not signed in */ }
  }
  return found;
}

/** Removes configured credentials and common token shapes from text before it is logged or reported. */
export function redact(text: string, env: NodeJS.ProcessEnv = process.env): string {
  let out = text;
  const secrets = storedSecrets(env.HOME || homedir());
  for (const [name, value] of Object.entries(env)) {
    if (value && value.length >= 8 && (SECRET_VARS.includes(name) || /(?:API_?KEY|TOKEN|SECRET)$/i.test(name))) secrets.push(value);
  }
  for (const value of secrets) out = out.split(value).join('[redacted]');
  return out.replace(/\bAIza[0-9A-Za-z_-]{20,}/g, '[redacted]').replace(/\bsk-[0-9A-Za-z_-]{16,}/g, '[redacted]').replace(/\bya29\.[0-9A-Za-z_-]{16,}/g, '[redacted]')
    .replace(/\bgh[pousr]_[0-9A-Za-z]{20,}/g, '[redacted]').replace(/\b(Bearer\s+)[0-9A-Za-z._~+/-]{16,}/gi, '$1[redacted]');
}

/** A report is agent-written text too: redact every field before it is stored or shown. */
function redactReport(report: AgentOutput, env: NodeJS.ProcessEnv): AgentOutput {
  const clean = (list: string[]) => list.map(x => redact(x, env));
  return { outcome: report.outcome, summary: redact(report.summary, env), evidence: clean(report.evidence), questions: clean(report.questions), conflicts: clean(report.conflicts) };
}

export function geminiArgs(input: Pick<AgentInput, 'model' | 'role'>): string[] {
  // The prompt arrives on stdin; -p "" switches to headless mode. YOLO is required because nobody can approve tool calls, and
  // --skip-trust because Gemini otherwise refuses to run headless in a new worktree.
  const args = ['--output-format', 'stream-json', '--approval-mode', 'yolo', '--skip-trust', '-p', ''];
  if (input.role !== 'implement') args.push('--admin-policy', READ_ONLY_POLICY);
  if (input.model) args.push('--model', input.model);
  return args;
}
export function opencodeArgs(input: Pick<AgentInput, 'model'>): string[] {
  const args = ['run', '--format', 'json'];
  if (input.model) args.push('--model', input.model);
  return args;
}
/** OpenCode asks for approval on some tools by default; headless runs must never wait for it. */
export function opencodeEnv(role: string, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const permission = role === 'implement' ? { edit: 'allow', bash: 'allow', webfetch: 'allow' } : { edit: 'deny', bash: 'allow', webfetch: 'allow' };
  return { ...env, OPENCODE_PERMISSION: JSON.stringify(permission) };
}
const READ_ONLY = 'This role is read-only: do not create, modify or delete any repository files. You may run read-only commands, builds and tests.\n\n';

type Parsed = { texts: string[]; error?: string; usage?: string; log: string[]; pending?: string; turn?: number };

/** Gemini streams text in fragments. Log whole lines only, so a credential split across fragments is still redacted. */
function flush(acc: Parsed) { if (acc.pending?.trim()) acc.log.push(acc.pending); acc.pending = ''; }
function stream(acc: Parsed, text: string) {
  const lines = ((acc.pending || '') + text).split('\n');
  acc.pending = lines.pop();
  acc.log.push(...lines.filter(x => x.trim()));
}
/** One JSON event per line. Unknown shapes are ignored so CLI version changes do not break runs. */
export function parseEvent(provider: CliProvider, line: string, acc: Parsed) {
  let event: any;
  try { event = JSON.parse(line); } catch { if (line.trim()) acc.log.push(line.trim()); return; }
  if (provider === 'gemini') {
    if (event.type === 'message' && event.role === 'assistant' && event.content) { acc.texts.push(String(event.content)); stream(acc, String(event.content)); return; }
    if (event.type !== 'message') flush(acc);
    if (event.type === 'tool_use') acc.turn = acc.texts.length;
    if (event.type === 'tool_use') acc.log.push(`tool: ${event.tool_name || event.name || ''}`);
    else if (event.type === 'tool_result' && event.status === 'error') acc.log.push(`tool error: ${event.error?.message || ''}`);
    else if (event.type === 'error') {
      const text = String(event.message || event.error?.message || JSON.stringify(event));
      if (event.severity === 'warning') acc.log.push(`warning: ${text}`); else { acc.error = text; acc.log.push(`error: ${text}`); }
    }
    else if (event.type === 'result') {
      if (event.status && event.status !== 'success') acc.error = String(event.error?.message || event.message || `Gemini finished with status ${event.status}`);
      const s = event.stats; if (s) { acc.usage = `tokens in=${s.input_tokens ?? s.input ?? '?'} out=${s.output_tokens ?? '?'} total=${s.total_tokens ?? '?'}`; acc.log.push(`usage: ${acc.usage}`); }
    }
  } else {
    if (event.type === 'text' && event.part?.text) { acc.texts.push(String(event.part.text)); acc.log.push(String(event.part.text)); }
    else if (event.type === 'tool_use') acc.log.push(`tool: ${event.part?.tool || ''}`);
    else if (event.type === 'error') { acc.error = String(event.error?.data?.message || event.error?.message || event.message || JSON.stringify(event.error || event)); acc.log.push(`error: ${acc.error}`); }
    else if (event.type === 'step_finish' && event.part?.tokens) { const t = event.part.tokens; acc.usage = `tokens in=${t.input ?? '?'} out=${t.output ?? '?'}${event.part.cost != null ? ` cost=${event.part.cost}` : ''}`; acc.log.push(`usage: ${acc.usage}`); }
  }
}

/** HEAD, tracked changes and untracked files. Undefined outside a git checkout. */
async function fingerprint(cwd: string): Promise<string | undefined> {
  const outputs: string[] = [];
  for (const args of [['rev-parse', 'HEAD'], ['status', '--porcelain', '--untracked-files=all'], ['diff', 'HEAD', '--binary']]) {
    const r = await command('git', args, cwd, 60000).catch(() => undefined);
    if (!r || r.code !== 0) return;
    outputs.push(r.stdout);
  }
  return createHash('sha256').update(outputs.join('\0')).digest('hex');
}

const blocked = (summary: string, errorType: string): AgentOutput => ({ outcome: 'blocked', summary, evidence: [], questions: [], conflicts: [], errorType });

export async function runCliProvider(provider: CliProvider, input: AgentInput, prompt: string, parseOutput: (t: string) => AgentOutput | undefined, classify: (e: string) => string): Promise<AgentOutput> {
  // Edit tools are denied per CLI, but a shell can still write. Read-only roles are therefore verified afterwards.
  const before = input.role === 'implement' ? undefined : await fingerprint(input.cwd);
  const result = await invoke(provider, input, prompt, parseOutput, classify);
  if (before && await fingerprint(input.cwd) !== before) {
    return blocked(`The read-only ${input.role} role changed files in the worktree, so its result was rejected. Inspect the worktree before resuming.`, 'failure');
  }
  return result;
}

async function invoke(provider: CliProvider, input: AgentInput, prompt: string, parseOutput: (t: string) => AgentOutput | undefined, classify: (e: string) => string): Promise<AgentOutput> {
  const text = (input.role === 'implement' ? '' : READ_ONLY) + prompt;
  const args = provider === 'gemini' ? geminiArgs(input) : opencodeArgs(input);
  const env = provider === 'opencode' ? opencodeEnv(input.role) : process.env;
  // OpenCode reports an unknown model only as "Unexpected server error", so check its own list first.
  if (provider === 'opencode' && input.model) {
    const models = await listOpencodeModels(command, input.cwd);
    if (models.length && !models.includes(input.model)) {
      return blocked(`Model unavailable: ${redact(input.model, env)} is not listed by "opencode models". No other model was substituted.`, 'model');
    }
  }
  if (input.signal.aborted) return blocked('Run cancelled', 'failure');
  const acc: Parsed = { texts: [], log: [] };
  const emit = (from: number) => { for (const m of acc.log.slice(from)) input.log(redact(m, env)); };
  const lineHandler = (line: string) => { const from = acc.log.length; parseEvent(provider, line, acc); emit(from); };
  let result;
  // Both CLIs read the prompt from stdin, which has no argument length limit.
  try { result = await command(provider, args, input.cwd, input.timeout, text, lineHandler, input.signal, env); }
  catch (e) { const m = redact(String(e), env); return blocked(m, classify(m)); }
  const from = acc.log.length; flush(acc); emit(from);
  if (input.signal.aborted) return blocked('Run cancelled', 'failure');
  // Prefer the text after the last tool call, then the last message, then everything.
  const parsed = parseOutput(acc.texts.slice(acc.turn || 0).join('')) || parseOutput(acc.texts.at(-1) || '') || parseOutput(acc.texts.join(''));
  if (parsed && !acc.error && result.code === 0) return redactReport(parsed, env);
  const message = redact(acc.error || result.stderr || result.stdout || (result.code === 0 ? 'Agent returned an invalid result' : 'Agent failed'), env).slice(-2000);
  const errorType = /ModelNotFoundError|Requested entity was not found/i.test(message) ? 'model' : classify(message);
  return blocked(result.code === 0 && !acc.error ? 'Agent returned an invalid result' : message, errorType);
}

export type ProviderStatus = { available: boolean; authenticated?: boolean; detail: string; models: string[] };
/** Gemini CLI has no model listing command. The Gemini API has one, which needs an API key; otherwise IDs are typed. */
async function listGeminiModels(key: string, request: typeof fetch): Promise<string[]> {
  try {
    const response = await request('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(5000) });
    if (!response.ok) return [];
    const body = await response.json() as { models?: { name: string; supportedGenerationMethods?: string[] }[] };
    return (body.models || []).filter(m => m.supportedGenerationMethods?.includes('generateContent') && m.name.startsWith('models/gemini')).map(m => m.name.slice('models/'.length));
  } catch { return []; }
}
export async function geminiStatus(env: NodeJS.ProcessEnv = process.env, home = homedir(), run = command, request: typeof fetch = fetch): Promise<ProviderStatus> {
  try {
    const r = await run('gemini', ['--version'], process.cwd(), 10000);
    if (r.code !== 0) return { available: false, detail: (r.stderr || r.stdout).trim().split('\n')[0], models: [] };
    const key = Boolean(env.GEMINI_API_KEY), cached = existsSync(join(home, '.gemini', 'oauth_creds.json'));
    return { available: true, authenticated: key || cached, detail: `${r.stdout.trim().split('\n')[0]} (${key ? 'API key' : cached ? 'cached Google sign-in' : 'not signed in'})`, models: key ? await listGeminiModels(env.GEMINI_API_KEY!, request) : [] };
  } catch (e) { return { available: false, detail: redact(String(e), env), models: [] }; }
}
async function listOpencodeModels(run: typeof command, cwd: string): Promise<string[]> {
  const r = await run('opencode', ['models'], cwd, 20000).catch(() => undefined);
  return r?.code === 0 ? r.stdout.split('\n').map(x => x.trim()).filter(x => /^[\w.-]+\/\S+$/.test(x)) : [];
}
export async function opencodeStatus(env: NodeJS.ProcessEnv = process.env, run = command): Promise<ProviderStatus> {
  try {
    const r = await run('opencode', ['--version'], process.cwd(), 10000);
    if (r.code !== 0) return { available: false, detail: (r.stderr || r.stdout).trim().split('\n')[0], models: [] };
    // `opencode models` lists provider/model for every configured upstream provider, so providers are discovered dynamically.
    const models = await listOpencodeModels(run, process.cwd());
    return { available: true, authenticated: models.length > 0, detail: r.stdout.trim().split('\n')[0] + (models.length ? '' : ' (no provider configured; run "opencode auth login")'), models };
  } catch (e) { return { available: false, detail: redact(String(e), env), models: [] }; }
}
