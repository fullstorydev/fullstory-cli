import { Command, Flags, type Interfaces } from '@oclif/core';
import { ExitCode } from './exit-codes.ts';
import {
  currentTerminal,
  errorJson,
  type OutputMode,
  resolveOutputMode,
  type Terminal,
} from './output.ts';
import { runUpdateCheck, shouldCheckForUpdates } from './update-check.ts';

interface ErrorFields {
  oclif?: { exit?: number };
  exitCode?: number;
  suggestions?: string[];
}

function exitCodeOf(error: unknown): number {
  const fields = error as ErrorFields;
  return fields.oclif?.exit ?? fields.exitCode ?? ExitCode.Unexpected;
}

/** Every Fullstory command extends this so flags, errors and output behave the same everywhere. */
export abstract class BaseCommand extends Command {
  static override enableJsonFlag = true;

  // Color libraries read --no-color from argv themselves. Declaring it lets the parser accept it.
  static override baseFlags = {
    'no-color': Flags.boolean({
      description: 'Turn off color. NO_COLOR does the same.',
      helpGroup: 'GLOBAL',
    }),
  };

  protected get terminal(): Terminal {
    return currentTerminal();
  }

  /** Agents and pipes get JSON, people at a terminal get text. */
  protected get outputMode(): OutputMode {
    return resolveOutputMode(process.env, this.terminal, super.jsonEnabled());
  }

  override jsonEnabled(): boolean {
    if (!this.ctor.enableJsonFlag) return false;
    return this.outputMode.format === 'json';
  }

  /** Error JSON goes to stderr so stdout only ever holds a successful result. */
  protected override async catch(error: Interfaces.CommandError): Promise<unknown> {
    if (!this.jsonEnabled()) return super.catch(error);
    // `this.exit(0)` throws too. It is not an error, so let oclif finish quietly.
    if (exitCodeOf(error) === ExitCode.Success) throw error;
    process.exitCode = process.exitCode ?? exitCodeOf(error);
    process.stderr.write(`${JSON.stringify(this.toErrorJson(error))}\n`);
    return undefined;
  }

  protected override async finally(error: Error | undefined): Promise<unknown> {
    await this.checkForUpdates();
    return super.finally(error);
  }

  /** Colors only help a person reading JSON in a terminal. */
  protected override logJson(json: unknown): void {
    if (this.outputMode.agent || !this.terminal.stdoutIsTTY) {
      process.stdout.write(`${JSON.stringify(json, null, 2)}\n`);
      return;
    }
    super.logJson(json);
  }

  /** The error JSON shape is a contract: `{ error: { code, message, hint? } }`. */
  protected override toErrorJson(error: unknown): unknown {
    const message = error instanceof Error ? error.message : String(error);
    const suggestions = (error as ErrorFields).suggestions;
    const hint = suggestions?.length ? suggestions.join(' ') : undefined;
    return errorJson(exitCodeOf(error), message, hint);
  }

  /** Placeholder until a command's real implementation lands. */
  protected notImplemented(): never {
    const command = this.id?.replaceAll(':', ' ') ?? 'This command';
    this.error(`"${command}" is not implemented yet.`, { exit: ExitCode.Unexpected });
  }

  private async checkForUpdates(): Promise<void> {
    if (!shouldCheckForUpdates(process.env, this.outputMode, this.terminal, this.config.version)) {
      return;
    }
    await runUpdateCheck({
      cacheDir: this.config.cacheDir,
      packageName: this.config.name,
      currentVersion: this.config.version,
      notify: message => process.stderr.write(`${message}\n`),
    });
  }
}
