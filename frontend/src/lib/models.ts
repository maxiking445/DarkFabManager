import type { Providers } from '../services/types.ts';

const CODEX_MODELS = ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-5.6-luna'];
const CLAUDE_MODELS = ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'opus', 'sonnet', 'haiku'];
const OLLAMA_FALLBACK = ['llama3.2', 'qwen2.5-coder', 'deepseek-coder-v2'];

export const acceptsModelId = (provider: string) => provider === 'gemini' || provider === 'opencode';

/** Model suggestions for a provider. The backend's live list wins; the constants only apply until it has loaded. */
export function modelOptions(provider: string, providers: Providers): string[] {
  const installed = providers.ollama?.models;
  const options: Record<string, string[]> = {
    codex: providers.codex?.models?.length ? providers.codex.models : CODEX_MODELS,
    claude: providers.claude?.models?.length ? providers.claude.models : CLAUDE_MODELS,
    ollama: installed?.length ? installed : OLLAMA_FALLBACK,
    // No hardcoded names: lists come from the CLI when available; otherwise users type a model ID.
    gemini: providers.gemini?.models || [],
    opencode: providers.opencode?.models || []
  };
  return options[provider] || [];
}
