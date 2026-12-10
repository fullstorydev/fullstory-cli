import { Command, Errors, Flags, type Interfaces } from '@oclif/core';
import { EnvVar } from './env.ts';
import { ExitCode } from './exit-codes.ts';
import { FullstoryError } from './http.ts';
import {
  currentTerminal,
  errorJson,
  type OutputMode,
  resolveOutputMode,
  type Terminal,
} from './output.ts';
import { isSafeApiUrl } from './region.ts';
import { runUpdateCheck, shouldCheckForUpdates } from './update-check.ts';

interface ErrorFields {
  oclif?: { exit?: number };
  exitCode?: number;
  suggestions?: string[];
  hint?: string;
}

function hintOf(error: unknown): string | undefined {
  const fields = error as ErrorFields;
  if (fields.hint) return fields.hint;
  return fields.suggestions?.length ? fields.suggestions.join(' ') : undefined;
}

function exitCodeOf(error: unknown): number {
  const fields = error as ErrorFields;
  return fields.oclif?.exit ?? fields.exitCode ?? ExitCode.Unexpected;
}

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
    const before = text.slice(Math.max(0, at - 32), at);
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

/** The `--json` error shape is a contract: `{ error: { code, message, hint? } }`. */
export function errorJsonOf(error: unknown): ReturnType<typeof errorJson> {
  const text = error instanceof Error ? error.message : String(error);
  const message = echoesArgv(error) ? redactFlagValues(text) : text;
  return errorJson(exitCodeOf(error), message, hintOf(error));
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

  /** Sent with every request so Fullstory can tell CLI traffic, and which agent ran it, apart. */
  protected get userAgent(): string {
    const agent = this.outputMode.agent;
    return [
      `fullstory-cli/${this.config.version}`,
      `node/${process.versions.node}`,
      process.platform,
      ...(agent ? [`agent/${agent}`] : []),
    ].join(' ');
  }

  /** FULLSTORY_API_URL receives the credential, so it must not be plain HTTP off this machine. */
  protected apiUrlOverride(): string | undefined {
    const override = process.env[EnvVar.ApiUrl];
    if (override && !isSafeApiUrl(override)) {
      this.error(`${EnvVar.ApiUrl} must be an https URL.`, {
        exit: ExitCode.Usage,
        suggestions: ['Use https://, or http:// only for localhost.'],
      });
    }
    return override || undefined;
  }

  /** Error JSON goes to stderr so stdout only ever holds a successful result. */
  protected override async catch(error: Interfaces.CommandError): Promise<unknown> {
    if (!this.jsonEnabled()) {
      // oclif prints a stack trace for errors it doesn't know. Ours carry a message and a hint.
      if (error instanceof FullstoryError) {
        const hint = error.hint;
        return super.catch(
          new Errors.CLIError(error.message, {
            exit: error.exitCode,
            ...(hint && { suggestions: [hint] }),
          }),
        );
      }
      return super.catch(error);
    }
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
    return errorJsonOf(error);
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
