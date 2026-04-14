import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import winston from 'winston';
import pc from 'picocolors';
import { loadEnv } from './config/env.mts';
import { PROVIDER_MODELS } from './config/models.mts';
import { createChatModel, createCodegenModel } from './llm/create-chat-model.mts';
import { runPipeline } from './orchestrator/pipeline.mts';
import { parseArgs, printHelp } from './cli/parse-args.mts';
import { createTelegramNotifier } from './notifications/telegram.mts';

async function main(): Promise<void> {
  const options = parseArgs(process.argv);

  if (options.command === `help`) {
    printHelp();
    process.exit(0);
  }

  const env = loadEnv();

  const logger = winston.createLogger({
    level: `info`,
    format: winston.format.combine(
      winston.format.timestamp(),
      winston.format.json(),
    ),
    transports: [
      new winston.transports.Console({
        format: winston.format.combine(
          winston.format.printf(({ timestamp, level, message }) => {
            const ts = pc.dim(String(timestamp));
            const msg = String(message);
            let colored: string;
            switch (level) {
              case `error`: colored = pc.red(pc.bold(`ERR`)); break;
              case `warn`: colored = pc.yellow(`WRN`); break;
              default: colored = pc.green(`INF`); break;
            }
            const coloredMsg = msg.startsWith(`Phase `) ? pc.cyan(pc.bold(msg))
              : msg.includes(`OK`) ? pc.green(msg)
              : msg.includes(`FAIL`) ? pc.red(msg)
              : msg;
            return `${ts} ${colored} ${coloredMsg}`;
          }),
        ),
      }),
    ],
  });

  // Read PRD
  const prdPath = resolve(options.prd!);
  logger.info(`Reading PRD from: ${prdPath}`);
  let prdText: string;
  try {
    prdText = await readFile(prdPath, `utf-8`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    logger.error(`Failed to read PRD: ${msg}`);
    process.exit(1);
  }
  logger.info(`PRD loaded (${prdText.length} chars)`);

  // Read API reference
  const apiRefPath = resolve(options.apiRef!);
  logger.info(`Reading API reference from: ${apiRefPath}`);
  let apiReference: string;
  try {
    apiReference = await gatherApiReference(apiRefPath);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    logger.error(`Failed to read API reference: ${msg}`);
    process.exit(1);
  }
  logger.info(`API reference loaded (${apiReference.length} chars)`);

  // Create LLM models
  const models = PROVIDER_MODELS[env.LLM_PROVIDER];
  const planningModel = createChatModel(env, models.planning);
  const codegenModel = createCodegenModel(env, models.codegen);
  const isCloud = env.LLM_PROVIDER === `ollama` && !!env.OLLAMA_API_KEY;

  // Review model chain: try Anthropic → OpenAI → local Ollama (different model) → cloud Ollama
  // Each model is tried in order; if one fails (e.g. billing), the next picks up.
  type ReviewEntry = { model: import("@langchain/core/language_models/chat_models").BaseChatModel; name: string };
  const reviewModels: ReviewEntry[] = [];

  if (env.ANTHROPIC_API_KEY) {
    const { ChatAnthropic } = await import("@langchain/anthropic");
    reviewModels.push({ model: new ChatAnthropic({ model: "claude-sonnet-4-6", temperature: 0.1, apiKey: env.ANTHROPIC_API_KEY }), name: "claude-sonnet-4-6 (Anthropic)" });
  }

  if (env.OPENAI_API_KEY) {
    const { ChatOpenAI } = await import("@langchain/openai");
    reviewModels.push({ model: new ChatOpenAI({ model: "gpt-5.4", temperature: 0.1, apiKey: env.OPENAI_API_KEY }), name: "gpt-5.4 (OpenAI)" });
  }

  // Local Ollama — different model from codegen
  {
    const { ChatOllama } = await import("@langchain/ollama");
    const codegenModelName = models.codegen.model;
    const localCandidates = [`qwen3.5:27b`, `gemma4:latest`].filter((m) => m !== codegenModelName);

    for (const candidate of localCandidates) {
      if (await isOllamaModelAvailable(env.OLLAMA_HOST, candidate)) {
        reviewModels.push({ model: new ChatOllama({ model: candidate, temperature: 0.1, baseUrl: env.OLLAMA_HOST }), name: `${candidate} (Ollama local)` });
        break;
      }
    }

    // Cloud Ollama as additional fallback
    if (env.OLLAMA_API_KEY) {
      const cloudModel = localCandidates[0] ?? `qwen3.5:27b`;
      reviewModels.push({ model: new ChatOllama({ model: cloudModel, temperature: 0.1, baseUrl: `https://api.ollama.com`, headers: { Authorization: `Bearer ${env.OLLAMA_API_KEY}` } }), name: `${cloudModel} (Ollama cloud)` });
    }
  }

  if (reviewModels.length === 0) {
    logger.warn(`No review models available — code review will be skipped`);
  }

  // Telegram notifications
  const projectName = prdText.match(/^#\s+(.+?)(?:\s*[-—]|$)/m)?.[1]?.trim() ?? `Flutter UI`;
  const notifier = createTelegramNotifier(env.TELEGRAM_BOT_TOKEN, env.TELEGRAM_CHAT_ID, projectName);
  if (notifier) {
    logger.info(`Telegram notifications enabled`);
  }

  logger.info(`LLM provider: ${env.LLM_PROVIDER}`);
  logger.info(`Planning model: ${models.planning.model}`);
  logger.info(`Codegen model: ${models.codegen.model}${isCloud ? ` (Ollama cloud)` : ``}`);
  logger.info(`Review chain: ${reviewModels.map((r) => r.name).join(` → `) || `none`}`);
  logger.info(`Max fix iterations: ${env.MAX_FIX_ITERATIONS}`);
  logger.info(`Max concurrency: ${env.MAX_CONCURRENCY}`);

  // Run pipeline
  const result = await runPipeline({
    prdText,
    apiReference,
    outputDir: resolve(options.output),
    maxConcurrency: env.MAX_CONCURRENCY,
    maxFixIterations: env.MAX_FIX_ITERATIONS,
    planningModel,
    codegenModel,
    reviewModels,
    notifier,
  }, logger);

  if (!result.ok) {
    logger.error(`Pipeline failed: ${result.error.message}`);
    process.exit(1);
  }

  logger.info(`=== Flutter UI Generation Complete ===`);
  logger.info(`Run ID: ${result.value.runId}`);
  logger.info(`Screens: ${result.value.screens.length}`);
  logger.info(`Files: ${result.value.totalFiles}`);
  logger.info(`Duration: ${result.value.durationMs}ms`);
  logger.info(`Output: ${resolve(options.output)}`);
}

async function gatherApiReference(refPath: string): Promise<string> {
  // Try reading as a single file first (e.g., assembled-index.mts)
  try {
    const content = await readFile(refPath, `utf-8`);
    return content;
  } catch {
    // Not a file — try as a directory
  }

  // Read all .mts files from the directory (src/ subfolder)
  const parts: string[] = [];
  const srcDir = join(refPath, `src`);

  async function readDir(dir: string, prefix: string): Promise<void> {
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = join(dir, entry);
      const relPath = prefix ? `${prefix}/${entry}` : entry;
      try {
        const content = await readFile(fullPath, `utf-8`);
        if (entry.endsWith(`.mts`) || entry.endsWith(`.ts`)) {
          parts.push(`// ${relPath}\n${content}`);
        }
      } catch {
        await readDir(fullPath, relPath);
      }
    }
  }

  await readDir(srcDir, `src`);

  if (parts.length === 0) {
    throw new Error(`No .mts/.ts files found in ${srcDir}`);
  }

  return parts.join(`\n\n`);
}

async function isOllamaModelAvailable(host: string, model: string): Promise<boolean> {
  try {
    const res = await fetch(`${host}/api/tags`, { signal: AbortSignal.timeout(3_000) });
    if (!res.ok) return false;
    const data = await res.json() as { models?: Array<{ name: string }> };
    return data.models?.some((m) => m.name === model || m.name.startsWith(`${model}:`)) ?? false;
  } catch {
    return false;
  }
}

main().catch((e) => {
  const msg = e instanceof Error ? e.message : String(e);
  process.stderr.write(`Unhandled error: ${msg}\n`);
  process.exit(1);
});
