// One text completion for the chat assistant. The model gets no tools: it cannot run commands, edit
// files or call MCP servers. Every DarkFab action goes through services/chat.ts.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { command, classify } from '../process.ts';

export type ChatModelInput = { provider: 'codex' | 'claude' | 'ollama'; model: string; system: string; transcript: string; signal: AbortSignal };

const TIMEOUT = 180000;
const CODEX_DISABLED = ['shell_tool', 'unified_exec', 'apps', 'plugins', 'multi_agent', 'browser_use', 'computer_use', 'image_generation', 'hooks', 'goals'];

/** Never bypasses the sandbox, and ignores the user config so no registered MCP server is loaded. */
export function codexChatArgs(model: string, cwd: string) {
  return ['--ask-for-approval', 'never', 'exec', '--ignore-user-config', '--ignore-rules', '--ephemeral', '--skip-git-repo-check',
    '--sandbox', 'read-only', ...CODEX_DISABLED.flatMap(feature => ['--disable', feature]), '-c', 'web_search="disabled"',
    '--json', '-C', cwd, ...(model ? ['--model', model] : []), '-'];
}

export function claudeChatArgs(model: string, system: string) {
  return ['--print', '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--setting-sources', '',
    '--disable-slash-commands', '--no-session-persistence', '--system-prompt', system, ...(model ? ['--model', model] : [])];
}

/** An error whose message is safe to show: raw CLI output may contain credentials or local details. */
export class ChatModelError extends Error {}

const failures: Record<string, string> = {
  auth: 'The provider rejected the sign-in. Sign in again under Settings.',
  quota: 'The provider reported a quota or rate limit. Try later or choose another provider.',
  model: 'The selected model is not available. Choose another model.',
  prerequisite: 'The provider is not installed or not set up. Check Settings.',
  environment: 'The provider could not be reached or timed out.'
};
const failure = (detail: string) => new ChatModelError(failures[classify(detail)] || 'The provider could not answer. Try again or choose another model.');

async function ollama(input: ChatModelInput) {
  if (!input.model) throw new ChatModelError('Choose an Ollama model.');
  const response = await fetch(`${process.env.OLLAMA_URL || 'http://127.0.0.1:11434'}/api/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    signal: AbortSignal.any([input.signal, AbortSignal.timeout(TIMEOUT)]),
    body: JSON.stringify({ model: input.model, stream: false, format: 'json', messages: [{ role: 'system', content: input.system }, { role: 'user', content: input.transcript }] })
  });
  if (!response.ok) throw failure(response.status === 404 ? 'model not found' : `HTTP ${response.status}`);
  return String((await response.json() as any).message?.content || '');
}

async function cli(input: ChatModelInput) {
  const cwd = mkdtempSync(join(tmpdir(), 'darkfab-chat-'));
  try {
    if (input.provider === 'claude') {
      const result = await command('claude', claudeChatArgs(input.model, input.system), cwd, TIMEOUT, input.transcript, undefined, input.signal);
      let response: any;
      try { response = JSON.parse(result.stdout); } catch { /* reported below */ }
      if (result.code !== 0 || !response || response.is_error) throw failure(result.stderr || result.stdout);
      return String(response.result || '');
    }
    const result = await command('codex', codexChatArgs(input.model, cwd), cwd, TIMEOUT, `${input.system}\n\n${input.transcript}`, undefined, input.signal);
    const answer = result.stdout.split('\n').map(line => { try { return JSON.parse(line); } catch { return null; } })
      .filter(event => event?.type === 'item.completed' && event.item?.type === 'agent_message').at(-1)?.item.text;
    if (result.code !== 0 || !answer) throw failure(result.stderr || result.stdout);
    return String(answer);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}

export async function completeChat(input: ChatModelInput) {
  try {
    return input.provider === 'ollama' ? await ollama(input) : await cli(input);
  } catch (error) {
    if (error instanceof ChatModelError) throw error;
    throw failure(String(error));
  }
}
