export interface CliOptions {
  readonly command: `run` | `help`;
  readonly prd?: string;
  readonly apiRef?: string;
  readonly output: string;
}

const HELP_TEXT = `
flutter-ui-agent — Generate Flutter mobile UI from a PRD + API reference

Usage:
  bun run src/index.mts --prd <flutter-prd.md> --api-ref <api-output-dir> [options]

Required:
  --prd <file>           Path to Flutter app PRD markdown file
  --api-ref <dir>        Path to generated API output (or assembled-index.mts)

Options:
  -o, --output <dir>     Output directory for generated Flutter project (default: ./flutter-app)
  -h, --help             Show this help message

Examples:
  bun run src/index.mts --prd bjj-open-mat-flutter-app.md --api-ref .workspace/<run-id>/output
  bun run src/index.mts --prd my-app.md --api-ref ./api-output -o ./my-flutter-app
`.trim();

export function printHelp(): void {
  console.log(HELP_TEXT);
}

export function parseArgs(argv: readonly string[]): CliOptions {
  const args = argv.slice(2);

  if (args.length === 0) {
    return { command: `help`, output: `./flutter-app` };
  }

  let prd: string | undefined;
  let apiRef: string | undefined;
  let output = `./flutter-app`;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const next = args[i + 1];

    switch (arg) {
      case `--help`:
      case `-h`:
        return { command: `help`, output };

      case `--prd`:
        if (!next || next.startsWith(`-`)) {
          console.error(`Error: --prd requires a file path`);
          process.exit(1);
        }
        prd = next;
        i++;
        break;

      case `--api-ref`:
        if (!next || next.startsWith(`-`)) {
          console.error(`Error: --api-ref requires a directory path`);
          process.exit(1);
        }
        apiRef = next;
        i++;
        break;

      case `-o`:
      case `--output`:
        if (!next || next.startsWith(`-`)) {
          console.error(`Error: --output requires a directory path`);
          process.exit(1);
        }
        output = next;
        i++;
        break;

      default:
        console.error(`Unknown option: ${arg}`);
        console.error(`Run with --help for usage information.`);
        process.exit(1);
    }
  }

  if (!prd) {
    console.error(`Error: --prd is required`);
    process.exit(1);
  }

  if (!apiRef) {
    console.error(`Error: --api-ref is required`);
    process.exit(1);
  }

  return { command: `run`, prd, apiRef, output };
}
