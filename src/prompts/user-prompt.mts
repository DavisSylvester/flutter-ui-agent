import type { ScreenTask } from '../types/screen-task.mts';

export function createPlanningPrompt(prdText: string, apiReference: string): string {
  // Extract just the endpoint signatures from the API reference — the planning
  // agent only needs to know what endpoints exist, not the full source code.
  const endpointLines = extractEndpointSignatures(apiReference);

  return [
    `## Flutter Mobile App PRD`,
    ``,
    `IMPORTANT: You are planning FLUTTER SCREENS for a mobile app, NOT backend code.`,
    ``,
    prdText,
    ``,
    `## Available API Endpoints (backend already exists — do not generate backend code)`,
    ``,
    endpointLines,
    ``,
    `Decompose the PRD into Flutter screen tasks. Output JSON array only.`,
    `Every task must have: screenId, screenName, description, apiEndpoints, role, dependsOn.`,
  ].join(`\n`);
}

function extractEndpointSignatures(apiReference: string): string {
  // Pull out lines that look like route definitions or endpoint comments
  const lines = apiReference.split(`\n`);
  const endpoints: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    // Match route patterns: .get('/...'), .post('/...'), GET /api/..., etc.
    if (/\.(get|post|put|patch|delete)\s*\(/.test(trimmed) ||
        /^(GET|POST|PUT|PATCH|DELETE)\s+\//.test(trimmed) ||
        /^-\s+(GET|POST|PUT|PATCH|DELETE)\s+\//.test(trimmed) ||
        /\/api\/v1\//.test(trimmed) && /endpoint|route/i.test(trimmed)) {
      endpoints.push(trimmed);
    }
  }

  if (endpoints.length > 0) {
    return endpoints.join(`\n`);
  }

  // Fallback: return a truncated version
  return apiReference.substring(0, 5000);
}

export function createScreenGenPrompt(
  task: ScreenTask,
  prdText: string,
  apiReference: string,
  dependencyCode?: string,
): string {
  const parts: string[] = [];

  parts.push(`## Task: Generate Flutter screen — ${task.screenName} (${task.screenId})`);
  parts.push(``);
  parts.push(`### Screen Description`);
  parts.push(task.description);
  parts.push(``);
  parts.push(`### User Role: ${task.role}`);
  parts.push(``);
  parts.push(`### API Endpoints Used by This Screen`);
  for (const endpoint of task.apiEndpoints) {
    parts.push(`- ${endpoint}`);
  }
  parts.push(``);

  parts.push(`### API Reference`);
  parts.push(apiReference.substring(0, 8000));
  parts.push(``);

  parts.push(`### PRD Context`);
  parts.push(prdText.substring(0, 5000));
  parts.push(``);

  if (dependencyCode) {
    parts.push(`### Available Code from Dependencies`);
    parts.push(`The following code has already been generated. Import from these files — do NOT recreate them.`);
    parts.push(dependencyCode.substring(0, 10000));
    parts.push(``);
  }

  parts.push(`### Instructions`);
  parts.push(`Generate ALL Dart files needed for this screen:`);
  parts.push(`1. The screen widget (in \`screens/\`)`);
  parts.push(`2. Any custom widgets (in \`widgets/\`)`);
  parts.push(`3. The Riverpod provider (in \`providers/\`)`);
  parts.push(`4. The data model if not already in dependencies (in \`models/\`)`);
  parts.push(``);
  parts.push(`Each file must be a complete, compilable Dart file with all imports.`);
  parts.push(`Use the Google Stitch design tokens from the system prompt.`);
  parts.push(`Handle loading, error, and empty states.`);

  return parts.join(`\n`);
}
