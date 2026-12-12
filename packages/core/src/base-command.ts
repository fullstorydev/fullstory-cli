import { Command, Errors, Flags, type Interfaces } from '@oclif/core';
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

  /**
   * Every parse failure is a usage error; oclif leaves some without an exit code. A mistyped flag's
   * value is never echoed, since it may be a secret (`--apikey=na1.…`).
   */
  protected override async parse<
    F extends Record<string, unknown>,
    B extends Record<string, unknown>,
    A extends Record<string, unknown>,
  >(
    options?: Interfaces.Input<F, B, A>,
    argv?: string[],
  ): Promise<Interfaces.ParserOutput<F, B, A>> {
    try {
      return await super.parse(options, argv);
    } catch (error) {
      if (error instanceof Errors.CLIError) {
        error.oclif.exit = ExitCode.Usage;
        error.message = error.message.replace(/(--?[\w-]+)=\S*/g, '$1=…');
      }
      throw error;
    }
  }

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
