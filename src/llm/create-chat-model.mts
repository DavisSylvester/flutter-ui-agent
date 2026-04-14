import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { ChatOllama } from "@langchain/ollama";
import { ChatOpenAI } from "@langchain/openai";
import { ChatAnthropic } from "@langchain/anthropic";
import type { EnvConfig } from "../config/env.mts";
import type { ModelConfig } from "../config/models.mts";

export function createChatModel(env: EnvConfig, config: ModelConfig): BaseChatModel {
  switch (env.LLM_PROVIDER) {
    case "ollama":
      return new ChatOllama({
        model: config.model,
        temperature: config.temperature,
        baseUrl: env.OLLAMA_HOST,
      });
    case "openai":
      return new ChatOpenAI({
        model: config.model,
        temperature: config.temperature,
        apiKey: env.OPENAI_API_KEY,
      });
    case "anthropic":
      return new ChatAnthropic({
        model: config.model,
        temperature: config.temperature,
        apiKey: env.ANTHROPIC_API_KEY,
      });
  }
}

/**
 * Create a codegen model that uses Ollama Cloud when OLLAMA_API_KEY is set,
 * otherwise falls back to local Ollama.
 */
export function createCodegenModel(env: EnvConfig, config: ModelConfig): BaseChatModel {
  if (env.LLM_PROVIDER === "ollama" && env.OLLAMA_API_KEY) {
    return new ChatOllama({
      model: config.model,
      temperature: config.temperature,
      baseUrl: "https://api.ollama.com",
      headers: { Authorization: `Bearer ${env.OLLAMA_API_KEY}` },
    });
  }
  return createChatModel(env, config);
}
