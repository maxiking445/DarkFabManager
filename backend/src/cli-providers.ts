import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { command } from './process.ts';
import type { AgentInput, AgentOutput } from './agents.ts';

/** Gemini CLI and OpenCode share one headless runner: build args, stream JSON events, parse the final report. */
export const CLI_PROVIDERS = ['gemini', 'opencode'] as const;
export type CliProvider = typeof CLI_PROVIDERS[number];
const SECRET_VARS = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'GROQ_API_KEY', 'XAI_API_KEY', 'DEEPSEEK_API_KEY', 'MISTRAL_API_KEY'];

/** Removes configured credentials and common token shapes from text before it is logged or reported. */
export function redact(text: string, env: NodeJS.ProcessEnv = process.env): string {
  let out = text;
  for (const name of Object.keys(env)) {
    const value = env[name];
    if (value && value.length >= 8 && (SECRET_VARS.includes(name) || /(?:API_?KEY|TOKEN|SECRET)$/i.test(name))) out = out.split(value).join('[redacted]');
  }
  return out.replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[redacted]').replace(/\bsk-[0-9A-Za-z_-]{16,}\b/g, '[redacted]').replace(/\b(Bearer\s+)[0-9A-Za-z._~+/-]{16,}/gi, '$1[redacted]');
}

export function geminiArgs(input: Pick<AgentInput, 'model'>): string[] {
  // The prompt arrives on stdin; -p "" switches to headless mode. YOLO is required because nobody can approve tool calls.
  const args = ['--output-format', 'stream-json', '--approval-mode', 'yolo', '-p', ''];
  if (input.model) args.push('--model', input.model);
  return args;
}
export function opencodeArgs(input: Pick<AgentInput, 'model' | 'prompt'>): string[] {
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

type Parsed = { texts: string[]; error?: string; usage?: string; log: string[] };
/** One JSON event per line. Unknown shapes are ignored so CLI version changes do not break runs. */
export function parseEvent(provider: CliProvider, line: string, acc: Parsed) {
  let event: any;
  try { event = JSON.parse(line); } catch { if (line.trim()) acc.log.push(line.trim()); return; }
  if (provider === 'gemini') {
    if (event.type === 'message' && event.role === 'assistant' && event.content) { acc.texts.push(String(event.content)); acc.log.push(String(event.content)); }
    else if (event.type === 'tool_use') acc.log.push(`tool: ${event.tool_name || event.name || ''}`);
    else if (event.type === 'tool_result' && event.status === 'error') acc.log.push(`tool error: ${event.error?.message || ''}`);
    else if (event.type === 'error') { acc.error = String(event.message || event.error?.message || JSON.stringify(event)); acc.log.push(`error: ${acc.error}`); }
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

export async function runCliProvider(provider: CliProvider, input: AgentInput, prompt: string, parseOutput: (t: string) => AgentOutput | undefined, classify: (e: string) => string): Promise<AgentOutput> {
  const bin = provider === 'gemini' ? 'gemini' : 'opencode';
  const text = (input.role === 'implement' ? '' : READ_ONLY) + prompt;
  const args = provider === 'gemini' ? geminiArgs(input) : opencodeArgs({ ...input, prompt: text });
  const env = provider === 'opencode' ? opencodeEnv(input.role) : process.env;
  if (provider === 'opencode') args.push(text);
  const acc: Parsed = { texts: [], log: [] };
  const lineHandler = (line: string) => { const before = acc.log.length; parseEvent(provider, line, acc); for (const m of acc.log.slice(before)) input.log(redact(m, env)); };
  let result;
  try { result = await command(bin, args, input.cwd, input.timeout, provider === 'gemini' ? text : undefined, lineHandler, input.signal, env); }
  catch (e) { const m = redact(String(e), env); return { outcome: 'blocked', summary: m, evidence: [], questions: [], conflicts: [], errorType: classify(m) }; }
  if (input.signal.aborted) return { outcome: 'blocked', summary: 'Run cancelled', evidence: [], questions: [], conflicts: [], errorType: 'failure' };
  const full = acc.texts.join('');
  const parsed = parseOutput(acc.texts.at(-1) || '') || parseOutput(full);
  if (parsed && !acc.error && result.code === 0) return parsed;
  const message = redact(acc.error || (result.stderr || result.stdout).slice(-2000) || (result.code === 0 ? 'Agent returned an invalid result' : 'Agent failed'), env).slice(-2000);
  return { outcome: 'blocked', summary: result.code === 0 && !acc.error ? 'Agent returned an invalid result' : message, evidence: [], questions: [], conflicts: [], errorType: classify(message) };
}

export type ProviderStatus = { available: boolean; authenticated?: boolean; detail: string; models: string[] };
export async function geminiStatus(env: NodeJS.ProcessEnv = process.env, home = homedir(), run = command): Promise<ProviderStatus> {
  try {
    const r = await run('gemini', ['--version'], process.cwd(), 10000);
    if (r.code !== 0) return { available: false, detail: (r.stderr || r.stdout).trim().split('\n')[0], models: [] };
    const key = Boolean(env.GEMINI_API_KEY), cached = existsSync(join(home, '.gemini', 'oauth_creds.json'));
    return { available: true, authenticated: key || cached, detail: `${r.stdout.trim().split('\n')[0]} (${key ? 'API key' : cached ? 'cached Google sign-in' : 'not signed in'})`, models: [] };
  } catch (e) { return { available: false, detail: redact(String(e), env), models: [] }; }
}
export async function opencodeStatus(env: NodeJS.ProcessEnv = process.env, run = command): Promise<ProviderStatus> {
  try {
    const r = await run('opencode', ['--version'], process.cwd(), 10000);
    if (r.code !== 0) return { available: false, detail: (r.stderr || r.stdout).trim().split('\n')[0], models: [] };
    // `opencode models` lists provider/model for every configured upstream provider, so providers are discovered dynamically.
    const m = await run('opencode', ['models'], process.cwd(), 20000).catch(() => ({ code: 1, stdout: '', stderr: '' }));
    const models = m.code === 0 ? m.stdout.split('\n').map(x => x.trim()).filter(x => /^[\w.-]+\/\S+$/.test(x)) : [];
    return { available: true, authenticated: models.length > 0, detail: r.stdout.trim().split('\n')[0] + (models.length ? '' : ' (no provider configured; run "opencode auth login")'), models };
  } catch (e) { return { available: false, detail: redact(String(e), env), models: [] }; }
}
