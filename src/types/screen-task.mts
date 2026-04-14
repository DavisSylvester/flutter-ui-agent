export interface ScreenTask {
  readonly screenId: string;
  readonly screenName: string;
  readonly description: string;
  readonly apiEndpoints: readonly string[];
  readonly role: `practitioner` | `gym_owner` | `shared`;
  readonly dependsOn: readonly string[];
}

export interface ScreenPlan {
  readonly screens: readonly ScreenTask[];
  readonly prdHash: string;
}

export interface GeneratedScreen {
  readonly screenId: string;
  readonly files: readonly GeneratedFile[];
  readonly modelUsed: string;
  readonly durationMs: number;
}

export interface GeneratedFile {
  readonly path: string;
  readonly content: string;
}

export interface PipelineResult {
  readonly runId: string;
  readonly screens: readonly GeneratedScreen[];
  readonly totalFiles: number;
  readonly durationMs: number;
}
