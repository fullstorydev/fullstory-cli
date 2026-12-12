import { Command, Errors, Flags, type Interfaces } from '@oclif/core';
import { ExitCode, errorCodeName } from './exit-codes.ts';

/**
 * True for errors that echo the command line back: parse errors (not the lists of missing
 * arguments, which show the command's own text) and "command X not found". Only
 * these are redacted, so a command's own message is never rewritten.
 */
export function echoesArgv(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (/^command .+ not found$/.test(error.message)) return true;
  // These list the command's own argument descriptions, not what was typed.
  if (/^(Missing \d+ required args?|Invalid argument spec)\b/.test(error.message)) return false;
  return 'parse' in error;
}

/**
 * Hides flag values in an error that echoes the command line, since a mistyped flag's value may be
 * a secret: everything after `--flag=` or `--flag:` (keeping oclif's own explanation after it),
 * `-fvalue`, and anything after the first space of a `-` word in `argv` (`"--api-key KEY"` passed
 * as one word). A value passed as a separate word reads as an argument and is not hidden.
 */
export function redactFlagValues(
  message: string,
  argv: readonly string[] = process.argv.slice(2),
): string {
  let redacted = message;
  for (const word of argv) {
    if (/^-\S*\s/.test(word)) redacted = redacted.replaceAll(word, () => `${word.split(/\s/)[0]}…`);
  }
  return redacted
    .replace(
      /(^|[\s,]|\[[\d;]*m)(-[^\s=:]*)[=:](?=\S).*?(?= cannot also be provided when using | to be one of: | not found$|$)/gm,
      '$1$2=…',
    )
    .replace(/(^|[\s:,])(-[A-Za-z])(?:[^\s=,]|,\S)\S*/g, '$1$2…');
}

/** The `--json` error shape is a contract: `{ error: { code, message } }`. */
export function errorJsonOf(error: unknown): { error: { code: string; message: string } } {
  const exitCode = (error as { oclif?: { exit?: number } }).oclif?.exit ?? ExitCode.Unexpected;
  const text = error instanceof Error ? error.message : String(error);
  const message = echoesArgv(error) ? redactFlagValues(text) : text;
  return { error: { code: errorCodeName(exitCode), message } };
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
        if (echoesArgv(error)) error.message = redactFlagValues(error.message, argv ?? this.argv);
      }
      throw error;
    }
  }

  protected override toErrorJson(error: unknown): unknown {
    return errorJsonOf(error);
  }

  /** Placeholder until a command's real implementation lands. */
  protected notImplemented(): never {
    const command = this.id?.replaceAll(':', ' ') ?? 'This command';
    this.error(`"${command}" is not implemented yet.`, { exit: ExitCode.Unexpected });
  }
}
