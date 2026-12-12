import { Command, Errors, Flags, type Interfaces } from '@oclif/core';
import { ExitCode, errorCodeName } from './exit-codes.ts';

/**
 * True for errors that echo the command line back: parse errors (not the lists of missing
 * arguments, which show the command's own text) and "command X not found". Only
 * these are redacted, so a command's own message is never rewritten.
 */
export function echoesArgv(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (/^command [\s\S]+ not found\.?$/i.test(error.message)) return true;
  // These list the command's own argument descriptions, not what was typed.
  if (/^(Missing \d+ required args?|Invalid argument spec)\b/.test(error.message)) return false;
  return 'parse' in error;
}

/** How an argv word that carries a flag value is shown, or undefined if it carries none. */
function maskedWord(word: string): string | undefined {
  if (/^-[^-]./s.test(word)) return `${word.slice(0, 2)}…`; // -kVALUE, -k=VALUE, "-k VALUE"
  const joined = /^(-[^\s=:]*)[=:]./s.exec(word); // --flag=VALUE, --flag:VALUE
  if (joined) return `${joined[1]}=…`;
  const spaced = /^(-\S*)\s/.exec(word); // "--flag VALUE" passed as one word
  if (spaced) return `${spaced[1]}…`;
  return undefined;
}

/** The ways oclif may echo an argv word that carries a flag value, each with its masked form. */
function echoesOf(word: string): Array<[string, string]> {
  // A word built as `"$ARGS --api-key KEY"` starts with a space.
  const lead = /^\s*/.exec(word)?.[0] ?? '';
  const flag = word.slice(lead.length);
  const echoes: Array<[string, string]> = [];
  const masked = maskedWord(flag);
  if (masked) echoes.push([word, `${lead}${masked}`]);
  // oclif strips known short boolean flags off the front (`help -nKEY`) and echoes `-` + the rest.
  for (
    let eaten = 2;
    eaten <= 8 && /^-[A-Za-z]/.test(flag) && /[A-Za-z]/.test(flag[eaten - 1] ?? '');
    eaten++
  ) {
    const rest = `-${flag.slice(eaten)}`;
    const restMasked = maskedWord(rest);
    if (restMasked) echoes.push([rest, restMasked]);
  }
  return echoes;
}

/**
 * Replaces each `word` in `text`, except inside a longer token (`-help` in oclif's `--help` hint,
 * `-ab` in `--no-abc`). A color code right before the word still counts as a boundary.
 */
function replaceWord(text: string, word: string, replacement: string): string {
  let result = '';
  let copiedUpTo = 0;
  let at = text.indexOf(word);
  while (at !== -1) {
    const before = text.slice(Math.max(0, at - 12), at);
    if (/[\w-]$/.test(before) && !/\[[\d;]*m$/.test(before)) {
      at = text.indexOf(word, at + 1);
      continue;
    }
    result += text.slice(copiedUpTo, at) + replacement;
    copiedUpTo = at + word.length;
    at = text.indexOf(word, copiedUpTo);
  }
  return result + text.slice(copiedUpTo);
}

/**
 * Hides flag values in an error that echoes the command line, since a mistyped flag's value may be
 * a secret. Every `-` word in `argv` that carries a value (`--flag=V`, `--flag:V`, `-fV`, or
 * `"--flag V"` as one word) is shown without it wherever it appears. The same shapes are then
 * masked by pattern, keeping oclif's explanation after them. A value passed as a separate word
 * reads as an argument and is not hidden.
 */
export function redactFlagValues(
  message: string,
  argv: readonly string[] = process.argv.slice(2),
): string {
  let redacted = message;
  const longestFirst = argv.flatMap(echoesOf).sort(([a], [b]) => b.length - a.length);
  for (const [echo, masked] of longestFirst) redacted = replaceWord(redacted, echo, masked);
  return redacted
    .replace(
      /(^|[\s,]|\[[\d;]*m)(-[^\s=:,[]*)[=:](?=\S).*?(?= cannot also be provided when using | to be one of: | not found\.?$|, |$)/gm,
      '$1$2=…',
    )
    .replace(/(^|[\s:,])(-[A-Za-z])(?:[^\s=,]|,\S)(?:[^\s,]|,\S)*/g, '$1$2…');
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
   * value is masked in the message, since it may be a secret (`--apikey=na1.…`).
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
