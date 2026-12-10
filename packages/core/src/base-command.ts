import { Command, Flags } from '@oclif/core';
import { ExitCode, errorCodeName } from './exit-codes.ts';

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

  /** The `--json` error shape is a contract: `{ error: { code, message } }`. */
  protected override toErrorJson(error: unknown): unknown {
    const exitCode = (error as { oclif?: { exit?: number } }).oclif?.exit ?? ExitCode.Unexpected;
    const message = error instanceof Error ? error.message : String(error);
    return { error: { code: errorCodeName(exitCode), message } };
  }

  /** Placeholder until a command's real implementation lands. */
  protected notImplemented(): never {
    const command = this.id?.replaceAll(':', ' ') ?? 'This command';
    this.error(`"${command}" is not implemented yet.`, { exit: ExitCode.Unexpected });
  }
}
