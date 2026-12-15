import type { Providers } from '../services/types.ts';

const CODEX_MODELS = ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-5.6-luna'];
const CLAUDE_MODELS = ['claude-sonnet-4-5', 'claude-opus-4-5', 'claude-haiku-4-5'];
const OLLAMA_FALLBACK = ['llama3.2', 'qwen2.5-coder', 'deepseek-coder-v2'];

/** Model suggestions for a provider; Ollama uses the models it reports when it is reachable. */
export function modelOptions(provider: string, providers: Providers): string[] {
  const installed = providers.ollama?.models;
  const options: Record<string, string[]> = {
    codex: CODEX_MODELS,
    claude: CLAUDE_MODELS,
    ollama: installed?.length ? installed : OLLAMA_FALLBACK
  };
  return options[provider] || [];
}
