export interface TelegramConfig {
  readonly botToken: string;
  readonly chatId: string;
  readonly projectName: string;
}

export class TelegramNotifier {

  private readonly apiBase: string;
  private readonly chatId: string;
  private readonly projectName: string;

  constructor(config: TelegramConfig) {
    this.apiBase = `https://api.telegram.org/bot${config.botToken}`;
    this.chatId = config.chatId;
    this.projectName = config.projectName;
  }

  public async send(message: string): Promise<void> {
    const text = `*${this.projectName}*\n${message}`;
    const url = `${this.apiBase}/sendMessage`;

    try {
      const response = await fetch(url, {
        method: `POST`,
        headers: { "Content-Type": `application/json` },
        body: JSON.stringify({
          chat_id: this.chatId,
          text,
          parse_mode: `Markdown`,
          disable_web_page_preview: true,
        }),
        signal: AbortSignal.timeout(10_000),
      });

      if (!response.ok) {
        const body = await response.text();
        console.error(`Telegram API error ${response.status}: ${body}`);
      }
    } catch {
      // Don't let notification failures break the pipeline
    }
  }

  public async screenStarted(screenId: string, screenName: string, progress: string): Promise<void> {
    await this.send(`🔄 *GENERATING* \`${screenId}\`\n${screenName}\n${progress}`);
  }

  public async screenDone(screenId: string, screenName: string, files: number, durationMs: number, progress: string, remaining: string): Promise<void> {
    await this.send(`✅ *DONE* \`${screenId}\`\n${screenName} — ${files} files (${Math.round(durationMs / 1000)}s)\n${progress}\n⏱ ${remaining}`);
  }

  public async screenFailed(screenId: string, screenName: string, error: string, progress: string, remaining: string): Promise<void> {
    await this.send(`❌ *FAILED* \`${screenId}\`\n${screenName}\n${error}\n${progress}\n⏱ ${remaining}`);
  }

  public async reviewIssues(screenId: string, issueCount: number, iteration: number): Promise<void> {
    await this.send(`🔍 *REVIEW* \`${screenId}\` — ${issueCount} issue(s), fixing (attempt ${iteration})`);
  }

  public async pipelineComplete(completed: number, failed: number, total: number, totalFiles: number, durationMs: number): Promise<void> {
    const bar = renderBar(completed, failed, total);
    const durMin = Math.floor(durationMs / 60000);
    const durSec = Math.round((durationMs % 60000) / 1000);
    await this.send(`🏁 *COMPLETE*\n${bar}\n${totalFiles} files generated in ${durMin}m ${durSec}s`);
  }

  public async pipelineFailed(error: string): Promise<void> {
    await this.send(`🚨 *PIPELINE FAILED*\n${error}`);
  }

  public async estimate(totalScreens: number, estimatedTime: string, rounds: number): Promise<void> {
    await this.send(`📋 *PLANNED* ${totalScreens} screens\n⏱ Estimated: ${estimatedTime} (${rounds} rounds)`);
  }
}

function renderBar(passed: number, failed: number, total: number): string {
  const width = 20;
  const passedBlocks = Math.round((passed / total) * width);
  const failedBlocks = Math.round((failed / total) * width);
  const remaining = width - passedBlocks - failedBlocks;
  return `[${`█`.repeat(passedBlocks)}${`▓`.repeat(failedBlocks)}${`░`.repeat(Math.max(0, remaining))}] ${passed}/${total}`;
}

export function createTelegramNotifier(
  botToken: string | undefined,
  chatId: string | undefined,
  projectName: string,
): TelegramNotifier | undefined {
  if (!botToken || !chatId) return undefined;
  return new TelegramNotifier({ botToken, chatId, projectName });
}
