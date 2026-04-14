import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { Logger } from 'winston';
import { mkdir, writeFile, appendFile, access } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import type { Result } from '../types/result.mts';
import { ok, err } from '../types/result.mts';
import type { ScreenTask, GeneratedScreen, GeneratedFile, PipelineResult } from '../types/screen-task.mts';
import { FLUTTER_SYSTEM_PROMPT, PLANNING_SYSTEM_PROMPT } from '../prompts/system-prompt.mts';
import { createPlanningPrompt, createScreenGenPrompt } from '../prompts/user-prompt.mts';
import { CODE_REVIEW_SYSTEM_PROMPT, createReviewUserPrompt } from '../prompts/review-prompt.mts';
import type { TelegramNotifier } from '../notifications/telegram.mts';

export interface PipelineConfig {
  readonly prdText: string;
  readonly apiReference: string;
  readonly outputDir: string;
  readonly maxConcurrency: number;
  readonly maxFixIterations: number;
  readonly planningModel: BaseChatModel;
  readonly codegenModel: BaseChatModel;
  readonly reviewModels: readonly { model: BaseChatModel; name: string }[];
  readonly signal?: AbortSignal;
  readonly notifier?: TelegramNotifier;
}

export async function runPipeline(
  config: PipelineConfig,
  logger: Logger,
): Promise<Result<PipelineResult, Error>> {
  const startMs = performance.now();
  const runId = crypto.randomUUID();
  const dateStr = new Date().toISOString().split(`T`)[0]!;

  logger.info(`Starting Flutter UI pipeline: ${runId}`);
  logger.info(`Output: ${config.outputDir}`);
  logger.info(`Max fix iterations: ${config.maxFixIterations}`);
  logger.info(`Max concurrency: ${config.maxConcurrency}`);

  await config.notifier?.send(`🚀 *STARTED*\nPipeline \`${runId.substring(0, 8)}\`\nConcurrency: ${config.maxConcurrency}, Fix iterations: ${config.maxFixIterations}`);

  // Phase 1: Plan screens
  logger.info(`Phase 1: Planning screens from PRD`);
  const planStartMs = performance.now();
  const planResult = await planScreens(config.planningModel, config.prdText, config.apiReference, logger);
  if (!planResult.ok) {
    await config.notifier?.pipelineFailed(`Planning failed: ${planResult.error.message}`);
    return err(planResult.error);
  }
  const planDurationMs = Math.round(performance.now() - planStartMs);

  const screens = planResult.value;
  logger.info(`Planning complete: ${screens.length} screens (${planDurationMs}ms)`);
  for (const screen of screens) {
    logger.info(`  [plan] ${screen.screenId} — ${screen.screenName} (${screen.role}) deps:[${screen.dependsOn.join(`, `)}]`);
  }

  // Write plan to output
  await mkdir(config.outputDir, { recursive: true });
  await writeFile(join(config.outputDir, `screen-plan.json`), JSON.stringify(screens, null, 2), `utf-8`);

  // Estimate total time
  const estimate = estimateDuration(screens, config.maxConcurrency, config.maxFixIterations, planDurationMs);
  logger.info(`Estimated time: ${estimate.formatted} (${estimate.rounds} rounds, ~${estimate.avgPerScreenSec}s per screen)`);

  await config.notifier?.estimate(screens.length, estimate.formatted, estimate.rounds);

  // Phase 2: Generate screens in parallel respecting dependency graph
  logger.info(`Phase 2: Generating ${screens.length} screens (concurrency: ${config.maxConcurrency}) with code review`);

  const completed = new Set<string>();
  const failed = new Set<string>();
  const screenTimings: number[] = [];
  let staggerIndex = 0; // cycles 0→1→2 (5s, 10s, 15s) then resets
  const generatedCode = new Map<string, string>();
  const generatedScreens: GeneratedScreen[] = [];
  const allReviewIssues: string[] = [];
  const inFlight = new Map<string, Promise<string>>();
  const screenMap = new Map(screens.map((s) => [s.screenId, s]));

  while (completed.size + failed.size < screens.length) {
    // Check for abort
    if (config.signal?.aborted) {
      logger.warn(`[executor] Abort signal received — stopping`);
      for (const screen of screens) {
        if (!completed.has(screen.screenId) && !failed.has(screen.screenId) && !inFlight.has(screen.screenId)) {
          failed.add(screen.screenId);
        }
      }
      break;
    }

    // Find ready screens: all dependencies completed, not running/done/failed
    const running = new Set(inFlight.keys());
    const ready = screens.filter((s) => {
      if (completed.has(s.screenId) || failed.has(s.screenId) || running.has(s.screenId)) return false;
      return s.dependsOn.every((dep) => completed.has(dep));
    });

    // Skip screens whose dependencies failed
    for (const screen of screens) {
      if (completed.has(screen.screenId) || failed.has(screen.screenId) || running.has(screen.screenId)) continue;
      if (screen.dependsOn.some((dep) => failed.has(dep))) {
        logger.warn(`  [skip] ${screen.screenId} — dependency failed`);
        failed.add(screen.screenId);
      }
    }

    // Nothing ready and nothing in flight — done
    if (ready.length === 0 && inFlight.size === 0) {
      break;
    }

    // Fill concurrency slots
    const slotsAvailable = config.maxConcurrency - inFlight.size;
    const toStart = ready.slice(0, slotsAvailable);

    for (let si = 0; si < toStart.length; si++) {
      const screen = toStart[si]!;

      // Stagger starts: 5s, 10s, 15s, then reset — avoids cloud throttling
      if (si > 0) {
        staggerIndex = (staggerIndex + 1) % 3;
        const delayMs = (staggerIndex + 1) * 5000;
        logger.info(`  [stagger] waiting ${delayMs / 1000}s before starting ${screen.screenId}`);
        await Bun.sleep(delayMs);
      }

      const progress = `[${completed.size}/${screens.length}]`;
      logger.info(`  [start] ${screen.screenId} — ${screen.screenName} ${progress}`);
      await config.notifier?.screenStarted(screen.screenId, screen.screenName, progress);

      const promise = (async (): Promise<string> => {
        const screenStartMs = performance.now();

        const result = await processScreen(
          screen, config, generatedCode, allReviewIssues, logger,
        );

        const screenDurMs = Math.round(performance.now() - screenStartMs);
        screenTimings.push(screenDurMs);

        const doneCount = completed.size + failed.size + 1;
        const remainingCount = screens.length - doneCount;
        const remaining = formatRemaining(screenTimings, remainingCount, config.maxConcurrency);
        const progressAfter = `[${doneCount}/${screens.length}]`;

        if (result) {
          generatedScreens.push(result);

          // Write files to disk
          for (const file of result.files) {
            const filePath = join(config.outputDir, file.path);
            await mkdir(dirname(filePath), { recursive: true });
            await writeFile(filePath, file.content, `utf-8`);
          }

          // Store code for downstream dependencies
          const allCode = result.files.map((f) => `// ${f.path}\n${f.content}`).join(`\n\n`);
          generatedCode.set(screen.screenId, allCode);

          completed.add(screen.screenId);
          logger.info(`  [done] ${screen.screenId} — ${result.files.length} files ${progressAfter} (${remaining} remaining)`);
          await config.notifier?.screenDone(screen.screenId, screen.screenName, result.files.length, screenDurMs, progressAfter, remaining);
        } else {
          failed.add(screen.screenId);
          logger.warn(`  [fail] ${screen.screenId} ${progressAfter} (${remaining} remaining)`);
          await config.notifier?.screenFailed(screen.screenId, screen.screenName, `Generation failed`, progressAfter, remaining);
        }

        return screen.screenId;
      })();

      inFlight.set(screen.screenId, promise);
    }

    // Wait for at least one to finish before looping
    if (inFlight.size > 0) {
      const finishedId = await Promise.race(inFlight.values());
      inFlight.delete(finishedId);
    }
  }

  // Write code review document if any issues were found
  if (allReviewIssues.length > 0) {
    const reviewDoc = [
      `# Code Review — ${dateStr}`,
      ``,
      `Generated by code review during Flutter UI generation.`,
      ``,
      ...allReviewIssues,
    ].join(`\n`);

    const reviewPath = join(config.outputDir, `code-review-${dateStr}.md`);
    await writeFile(reviewPath, reviewDoc, `utf-8`);
    logger.info(`Code review written to ${reviewPath}`);
  }

  const durationMs = Math.round(performance.now() - startMs);
  const totalFiles = generatedScreens.reduce((s, g) => s + g.files.length, 0);

  // Write summary
  await writeFile(join(config.outputDir, `generation-summary.json`), JSON.stringify({
    runId,
    durationMs,
    totalScreens: screens.length,
    generatedScreens: generatedScreens.length,
    failedScreens: failed.size,
    totalFiles,
    reviewIssuesFound: allReviewIssues.length,
  }, null, 2), `utf-8`);

  logger.info(`Pipeline complete: ${completed.size}/${screens.length} screens, ${totalFiles} files in ${durationMs}ms`);

  await config.notifier?.pipelineComplete(completed.size, failed.size, screens.length, totalFiles, durationMs);

  return ok({ runId, screens: generatedScreens, totalFiles, durationMs });
}

// --- Per-screen processor (codegen + review + fix loop) ---

async function processScreen(
  screen: ScreenTask,
  config: PipelineConfig,
  generatedCode: Map<string, string>,
  allReviewIssues: string[],
  logger: Logger,
): Promise<GeneratedScreen | undefined> {
  // Gather dependency code
  let dependencyCode: string | undefined;
  if (screen.dependsOn.length > 0) {
    const depParts: string[] = [];
    for (const depId of screen.dependsOn) {
      const depCode = generatedCode.get(depId);
      if (depCode) {
        depParts.push(`// --- From ${depId} ---\n${depCode}`);
      }
    }
    if (depParts.length > 0) {
      dependencyCode = depParts.join(`\n\n`);
    }
  }

  let lastGenerated: GeneratedScreen | undefined;
  let lastIssues: string | undefined;
  let accumulatedKnowledge = ``;
  const MAX_CODEGEN_RETRIES = 3;
  const kbDir = join(config.outputDir, `.docs`, `knowledge-base`);
  await mkdir(kbDir, { recursive: true });

  for (let iteration = 0; iteration < config.maxFixIterations; iteration++) {
    const isFixAttempt = iteration > 0;
    const label = isFixAttempt ? `fix ${iteration}/${config.maxFixIterations}` : `generate`;

    // Build context from accumulated knowledge
    const knowledgeContext = accumulatedKnowledge
      ? `\n\n### Knowledge Base (errors from previous attempts)\n\n${accumulatedKnowledge}`
      : undefined;

    // Retry codegen on failure (e.g. truncated response) with backoff
    let genResult: Result<GeneratedScreen, Error> | undefined;
    for (let retry = 0; retry < MAX_CODEGEN_RETRIES; retry++) {
      genResult = await generateScreen(
        config.codegenModel,
        screen,
        config.prdText,
        config.apiReference,
        dependencyCode,
        isFixAttempt ? lastIssues : undefined,
        knowledgeContext,
        logger,
      );

      if (genResult.ok) break;

      const errorMsg = genResult.error.message;
      const backoffMs = (retry + 1) * 2000;
      logger.warn(`  [${screen.screenId}:${label}] Codegen failed (attempt ${retry + 1}/${MAX_CODEGEN_RETRIES}): ${errorMsg}`);

      // Write knowledge base entry for codegen failure
      const kbEntry = [
        `# ${screen.screenId} — Codegen Failure (iteration ${iteration + 1}, attempt ${retry + 1})`,
        ``,
        `## Error`,
        errorMsg,
        ``,
        `## Plan to Fix`,
        errorMsg.includes(`No Dart code blocks`) || errorMsg.includes(`Empty response`)
          ? `The model returned a truncated or empty response. This is likely due to cloud API throttling under concurrent load. Retry with backoff. If persistent, the prompt may be too large — reduce the API reference context or dependency code size.`
          : `Unexpected codegen error. Retry with the same prompt. If the error persists across retries, escalate to a different model or simplify the screen task.`,
        ``,
      ].join(`\n`);

      const kbPath = join(kbDir, `${screen.screenId}.md`);
      await appendOrWrite(kbPath, kbEntry);
      accumulatedKnowledge += `\n---\n${kbEntry}`;

      if (retry < MAX_CODEGEN_RETRIES - 1) {
        logger.info(`  [${screen.screenId}:${label}] Retrying in ${backoffMs / 1000}s...`);
        await Bun.sleep(backoffMs);
      }
    }

    if (!genResult || !genResult.ok) {
      logger.warn(`  [${screen.screenId}:${label}] FAILED after ${MAX_CODEGEN_RETRIES} attempts`);
      break;
    }

    lastGenerated = genResult.value;
    logger.info(`  [${screen.screenId}:${label}] ${lastGenerated.files.length} files (${lastGenerated.durationMs}ms)`);

    // Review
    logger.info(`  [${screen.screenId}:review] Sending for code review...`);
    const reviewResult = await reviewCode(config.reviewModels, lastGenerated.files, logger);

    if (!reviewResult.ok) {
      logger.warn(`  [${screen.screenId}:review] Review failed: ${reviewResult.error.message} — accepting as-is`);
      break;
    }

    const reviewText = reviewResult.value;

    if (reviewText.trim().toUpperCase().startsWith(`LGTM`)) {
      logger.info(`  [${screen.screenId}:review] LGTM`);
      break;
    }

    const issueCount = (reviewText.match(/^\d+\./gm) ?? []).length;
    logger.warn(`  [${screen.screenId}:review] ${issueCount} issue(s) found`);
    lastIssues = reviewText;

    // Write knowledge base entry for review issues
    const kbEntry = [
      `# ${screen.screenId} — Review Issues (iteration ${iteration + 1})`,
      ``,
      `## Issues Found (${issueCount})`,
      reviewText,
      ``,
      `## Plan to Fix`,
      `Re-generate the screen code addressing each numbered issue above. Focus on:`,
      ...reviewText.split(`\n`).filter((l) => /^\d+\./.test(l)).map((l) => `- ${l.replace(/^\d+\.\s*/, ``)}`),
      ``,
    ].join(`\n`);

    const kbPath = join(kbDir, `${screen.screenId}.md`);
    await appendOrWrite(kbPath, kbEntry);
    accumulatedKnowledge += `\n---\n${kbEntry}`;

    allReviewIssues.push(
      `## ${screen.screenId} — ${screen.screenName} (iteration ${iteration + 1})\n\n${reviewText}`,
    );

    if (iteration === config.maxFixIterations - 1) {
      logger.warn(`  [${screen.screenId}:review] Max fix iterations — accepting last version`);
    }
  }

  return lastGenerated;
}

// --- Planning ---

async function planScreens(
  model: BaseChatModel,
  prdText: string,
  apiReference: string,
  logger: Logger,
): Promise<Result<ScreenTask[], Error>> {
  const messages = [
    new SystemMessage(PLANNING_SYSTEM_PROMPT),
    new HumanMessage(createPlanningPrompt(prdText, apiReference)),
  ];

  const response = await model.invoke(messages);
  const content = typeof response.content === `string` ? response.content : ``;

  const jsonMatch = content.match(/\[[\s\S]*\]/);
  if (!jsonMatch) {
    return err(new Error(`Planning agent did not return a JSON array`));
  }

  try {
    const raw = JSON.parse(jsonMatch[0]) as unknown[];
    if (!Array.isArray(raw) || raw.length === 0) {
      return err(new Error(`Planning agent returned empty or non-array JSON`));
    }

    const validated: ScreenTask[] = [];
    for (const item of raw) {
      const obj = item as Record<string, unknown>;
      const screenId = obj.screenId ?? obj.screen_id ?? obj.id;
      const screenName = obj.screenName ?? obj.screen_name ?? obj.name;
      const description = obj.description ?? obj.task ?? ``;
      const apiEndpoints = obj.apiEndpoints ?? obj.api_endpoints ?? obj.endpoints ?? [];
      const role = obj.role ?? `shared`;
      const dependsOn = obj.dependsOn ?? obj.depends_on ?? [];

      if (typeof screenId !== `string` || typeof screenName !== `string`) {
        logger.warn(`[plan] Skipping invalid task — missing screenId or screenName: ${JSON.stringify(obj).substring(0, 200)}`);
        continue;
      }

      validated.push({
        screenId: screenId as string,
        screenName: screenName as string,
        description: String(description),
        apiEndpoints: Array.isArray(apiEndpoints) ? apiEndpoints.map(String) : [],
        role: ([`practitioner`, `gym_owner`, `shared`].includes(String(role)) ? String(role) : `shared`) as ScreenTask[`role`],
        dependsOn: Array.isArray(dependsOn) ? dependsOn.map(String) : [],
      });
    }

    if (validated.length === 0) {
      return err(new Error(`Planning agent returned tasks but none had valid screenId/screenName fields`));
    }

    return ok(validated);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return err(new Error(`Failed to parse planning output: ${msg}`));
  }
}

// --- Screen Generation ---

async function generateScreen(
  model: BaseChatModel,
  task: ScreenTask,
  prdText: string,
  apiReference: string,
  dependencyCode: string | undefined,
  reviewFeedback: string | undefined,
  knowledgeContext: string | undefined,
  logger: Logger,
): Promise<Result<GeneratedScreen, Error>> {
  const startMs = performance.now();

  let userPrompt = createScreenGenPrompt(task, prdText, apiReference, dependencyCode);

  if (reviewFeedback) {
    userPrompt += `\n\n### Code Review Feedback (fix these issues)\n\n${reviewFeedback}`;
  }

  if (knowledgeContext) {
    userPrompt += knowledgeContext;
  }

  const messages = [
    new SystemMessage(FLUTTER_SYSTEM_PROMPT),
    new HumanMessage(userPrompt),
  ];

  const response = await model.invoke(messages);
  const content = typeof response.content === `string` ? response.content : ``;

  if (!content || content.trim().length === 0) {
    return err(new Error(`Empty response for screen ${task.screenId}`));
  }

  const files = parseDartCodeBlocks(content);
  if (files.length === 0) {
    // Log the first 500 chars of the response so we can debug the format
    logger.warn(`[parser] Raw response preview for ${task.screenId}: ${content.substring(0, 500)}`);
    return err(new Error(`No Dart code blocks found for screen ${task.screenId}`));
  }

  const durationMs = Math.round(performance.now() - startMs);

  return ok({ screenId: task.screenId, files, modelUsed: `codegen`, durationMs });
}

// --- Code Review (with fallback chain) ---

async function reviewCode(
  reviewModels: readonly { model: BaseChatModel; name: string }[],
  files: readonly GeneratedFile[],
  logger: Logger,
): Promise<Result<string, Error>> {
  const messages = [
    new SystemMessage(CODE_REVIEW_SYSTEM_PROMPT),
    new HumanMessage(createReviewUserPrompt(files)),
  ];

  for (const { model, name } of reviewModels) {
    try {
      const response = await model.invoke(messages);
      const content = typeof response.content === `string` ? response.content : ``;

      if (!content || content.trim().length === 0) {
        logger.warn(`[review] Empty response from ${name} — trying next`);
        continue;
      }

      return ok(content.trim());
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      logger.warn(`[review] ${name} failed: ${msg.substring(0, 200)} — trying next`);
    }
  }

  return err(new Error(`All review models failed`));
}

// --- Time Estimation ---

interface DurationEstimate {
  readonly totalSeconds: number;
  readonly rounds: number;
  readonly avgPerScreenSec: number;
  readonly formatted: string;
}

function estimateDuration(
  screens: readonly ScreenTask[],
  maxConcurrency: number,
  maxFixIterations: number,
  planDurationMs: number,
): DurationEstimate {
  // Use the planning call as a baseline for LLM speed on this hardware.
  // Codegen calls are typically 2-4x longer than planning; review calls ~1x.
  // A screen with 1 codegen + 1 review ≈ 3x the planning time.
  // With fix iterations, multiply by avg ~1.5 (some pass first try, some need 2-3).
  const planSec = planDurationMs / 1000;
  const codegenMultiplier = 3;
  const fixOverhead = 1 + (maxFixIterations - 1) * 0.3; // ~30% chance of needing each extra iteration
  const avgPerScreenSec = Math.round(planSec * codegenMultiplier * fixOverhead);

  // Calculate rounds: group screens by dependency depth
  const depthMap = new Map<string, number>();
  function getDepth(screenId: string): number {
    if (depthMap.has(screenId)) return depthMap.get(screenId)!;
    const screen = screens.find((s) => s.screenId === screenId);
    if (!screen || screen.dependsOn.length === 0) {
      depthMap.set(screenId, 0);
      return 0;
    }
    const maxDepDep = Math.max(...screen.dependsOn.map(getDepth));
    const depth = maxDepDep + 1;
    depthMap.set(screenId, depth);
    return depth;
  }
  for (const screen of screens) getDepth(screen.screenId);

  // Group by depth, then figure out how many rounds each depth takes
  const depthGroups = new Map<number, number>();
  for (const [, depth] of depthMap) {
    depthGroups.set(depth, (depthGroups.get(depth) ?? 0) + 1);
  }

  let rounds = 0;
  for (const [, count] of depthGroups) {
    rounds += Math.ceil(count / maxConcurrency);
  }

  const totalSeconds = rounds * avgPerScreenSec;

  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours}h`);
  parts.push(`${minutes}m`);
  const formatted = parts.join(` `);

  return { totalSeconds, rounds, avgPerScreenSec, formatted };
}

function formatRemaining(timings: readonly number[], remainingScreens: number, concurrency: number): string {
  if (timings.length === 0 || remainingScreens <= 0) return `done`;

  // Use rolling average of actual screen durations
  const avgMs = timings.reduce((a, b) => a + b, 0) / timings.length;
  const rounds = Math.ceil(remainingScreens / concurrency);
  const totalMs = rounds * avgMs;

  const totalSec = Math.round(totalMs / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);

  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours}h`);
  parts.push(`${minutes}m`);
  return `~${parts.join(` `)} remaining`;
}

// --- File helpers ---

async function appendOrWrite(filePath: string, content: string): Promise<void> {
  try {
    await access(filePath);
    await appendFile(filePath, `\n\n---\n\n${content}`, `utf-8`);
  } catch {
    await writeFile(filePath, content, `utf-8`);
  }
}

// --- Parser ---

function parseDartCodeBlocks(content: string): GeneratedFile[] {
  const files: GeneratedFile[] = [];

  // Pattern 1: ```lib/path/file.dart  or  ```path/file.dart
  const pathRegex = /```([^\n]+\.dart)\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = pathRegex.exec(content)) !== null) {
    const path = match[1]?.trim();
    const code = match[2]?.trim();
    if (path && code) {
      const normalized = path
        .replace(/^\.\//, ``)
        .replace(/^\//, ``)
        .replace(/\\/g, `/`);
      if (!normalized.includes(`..`)) {
        files.push({ path: normalized, content: code });
      }
    }
  }

  // Pattern 2: ```dart with a // filename comment on the first line
  if (files.length === 0) {
    const dartRegex = /```dart\n([\s\S]*?)```/g;
    let fileIndex = 0;
    while ((match = dartRegex.exec(content)) !== null) {
      const code = match[1]?.trim();
      if (!code) continue;

      // Try to extract filename from first line comment: // lib/path/file.dart
      const firstLine = code.split(`\n`)[0] ?? ``;
      const pathMatch = firstLine.match(/^\/\/\s*(.+\.dart)/);
      let path: string;

      if (pathMatch?.[1]) {
        path = pathMatch[1].trim().replace(/^\.\//, ``).replace(/^\//, ``).replace(/\\/g, `/`);
      } else {
        // Infer from class/function name in the code
        const classMatch = code.match(/class\s+(\w+)/);
        const name = classMatch?.[1]
          ? classMatch[1].replace(/([A-Z])/g, (m, c, i) => (i > 0 ? `_` : ``) + c.toLowerCase())
          : `screen_${fileIndex}`;
        path = `lib/${name}.dart`;
        fileIndex++;
      }

      if (!path.includes(`..`)) {
        files.push({ path, content: code });
      }
    }
  }

  return files;
}
