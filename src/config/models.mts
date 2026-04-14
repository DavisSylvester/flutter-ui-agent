import type { LlmProvider } from './env.mts';

export interface ModelConfig {
  readonly model: string;
  readonly temperature: number;
}

export const PROVIDER_MODELS: Readonly<Record<LlmProvider, { planning: ModelConfig; codegen: ModelConfig }>> = {
  ollama: {
    planning: { model: `qwen3-coder-next`, temperature: 0.3 },
    codegen: { model: `qwen3-coder-next`, temperature: 0.2 },
  },
  openai: {
    planning: { model: `gpt-5.4`, temperature: 0.3 },
    codegen: { model: `gpt-5.4`, temperature: 0.2 },
  },
  anthropic: {
    planning: { model: `claude-sonnet-4-6`, temperature: 0.3 },
    codegen: { model: `claude-sonnet-4-6`, temperature: 0.2 },
  },
};
