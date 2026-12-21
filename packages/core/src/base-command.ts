import { format } from 'node:util';
import { Command, Errors, Flags, type Interfaces, ux } from '@oclif/core';
import { printBanner, shouldShowBanner } from './banner/index.ts';
import { EnvVar } from './env.ts';
import { ExitCode } from './exit-codes.ts';
import { type FetchLike, FullstoryError } from './http.ts';
import {
  currentTerminal,
  errorJson,
  type OutputMode,
  printable,
  resolveOutputMode,
  type Terminal,
  terminalSafeJson,
} from './output.ts';
import { isSafeApiUrl, unsafeApiUrl } from './region.ts';
import {
  recordNotice,
  retryLater,
  runUpdateCheck,
  shouldCheckForUpdates,
  tooSlow,
} from './update-check.ts';

// How long a finished command waits for a slow registry before it shows the cached version instead.
const updateCheckGraceMs = 300;

interface ErrorFields {
  oclif?: { exit?: number };
  exitCode?: number;
  suggestions?: string[];
  hint?: string;
}

function hintOf(error: unknown): string | undefined {
  const fields = (error ?? {}) as ErrorFields;
  if (typeof fields.hint === 'string' && fields.hint) return fields.hint;
  // Third-party errors may carry anything here; keep only strings.
  const lines = Array.isArray(fields.suggestions)
    ? fields.suggestions.filter(line => typeof line === 'string')
    : [];
  return lines.length ? lines.join(' ') : undefined;
}

// Only a real failure code: 0 or a stray value like 256 or 'x' would hide the failure or throw.
function isFailureCode(exitCode: unknown): exitCode is number {
  return (
    typeof exitCode === 'number' && Number.isInteger(exitCode) && exitCode >= 1 && exitCode <= 255
  );
}

function exitCodeOf(error: unknown): number {
  const fields = (error ?? {}) as ErrorFields;
  const exitCode = fields.oclif?.exit ?? fields.exitCode;
  return isFailureCode(exitCode) ? exitCode : ExitCode.Unexpected;
}

/** A thrown plain object with a string `message` reads like an Error. */
function messageOf(error: unknown): string {
  const ownMessage = (error as { message?: unknown } | undefined)?.message;
  if (typeof ownMessage === 'string') return ownMessage;
  try {
    return String(error);
  } catch {
    // An object without a prototype has no toString.
    return 'Unknown error.';
  }
}

function printableLines(text: string): string {
  return printable(text, { keepLineBreaks: true });
}

// What oclif reads from an error and its causes. It prints the strings.
const printedKeys = ['name', 'message', 'code', 'ref', 'stack'];
const readKeys = [
  ...printedKeys,
  'suggestions',
  'cause',
  'bang',
  'oclif',
  'skipOclifErrorHandling',
];

/**
 * A copy of the error cleaned with `printable` in what oclif prints: name, message, code,
 * ref, suggestions and stack (shown in debug mode), and the same for each cause. Each key is read
 * from the original, since getters such as DOMException's throw on any other object. The copy
 * keeps the prototype, so `instanceof` still works; a cause becomes a plain object.
 */
function printableCopy<T extends object>(error: T, copied = new Set<object>(), isCause = false): T {
  copied.add(error);
  const copy = Object.create(isCause ? Object.prototype : Object.getPrototypeOf(error)) as T;
  const parts = error as Record<string, unknown>;
  for (const key of new Set([...Object.keys(error), ...readKeys])) {
    if (!(key in error)) continue;
    Object.defineProperty(copy, key, {
      value: printableValue(key, parts[key], copied),
      writable: true,
      configurable: true,
      enumerable: Object.keys(error).includes(key),
    });
  }
  return copy;
}

function printableValue(key: string, value: unknown, copied: Set<object>): unknown {
  if (printedKeys.includes(key) && typeof value === 'string') return printableLines(value);
  if (key === 'suggestions' && Array.isArray(value)) {
    return value.map(suggestion =>
      typeof suggestion === 'string' ? printableLines(suggestion) : suggestion,
    );
  }
  if (key === 'cause' && typeof value === 'object' && value !== null && !copied.has(value)) {
    return printableCopy(value, copied, true);
  }
  return value;
}

/** oclif's text path reads `error.oclif` and sets process.exitCode from `error.exitCode` as is. */
function textSafe(error: unknown): Interfaces.CommandError {
  // Messages can hold server text, which must not retitle, clear or move around the terminal.
  const safe = printableCopy(
    error instanceof Error ? error : Object.assign(new Error(messageOf(error)), error),
  ) as Interfaces.CommandError;
  if (safe.exitCode !== undefined && !isFailureCode(safe.exitCode)) delete safe.exitCode;
  // oclif exits with `oclif.exit` as is; 1.5 or 'x' would throw and replace the message.
  const exit = safe.oclif?.exit;
  const quietExit = safe instanceof Errors.ExitError && exit === 0;
  if (safe.oclif && exit !== undefined && !quietExit && !isFailureCode(exit)) {
    safe.oclif.exit = ExitCode.Unexpected;
  }
  return safe;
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

let oneErrorPerProcess = false;
let errorWritten = false;
let writtenExitCode: number | string | undefined;

/**
 * The CLI entry point calls this once. After the first error line, later `writeErrorJson` calls
 * write nothing, keep the exit code and return true, so that line stays the only one.
 */
export function writeOneErrorPerProcess(): void {
  oneErrorPerProcess = true;
}

/** True once `writeErrorJson` has written an error line in this process. */
export function errorLineWritten(): boolean {
  return errorWritten;
}

/**
 * Writes error JSON to stderr, so stdout only ever holds a successful result, and sets
 * `process.exitCode` from the error unless one is set already. Returns false when there is nothing
 * to report and oclif should finish quietly. JSON without the `{ error: { code, message } }` shape
 * is replaced by the error's own. See `writeOneErrorPerProcess` for the CLI's one-line rule.
 */
export function writeErrorJson(error: unknown, json: unknown): boolean {
  // `this.exit(n)` throws too. It is not an error, so oclif exits with n and prints nothing.
  if (error instanceof Errors.ExitError) {
    // `this.exit(256)` would wrap to 0.
    if (error.oclif.exit !== 0 && !isFailureCode(error.oclif.exit)) {
      error.oclif.exit = ExitCode.Unexpected;
    }
    // Set it now: if the reader closes stdout before oclif exits, the EPIPE exit uses this code.
    process.exitCode = process.exitCode ?? error.oclif.exit;
    return false;
  }
  // A line already written stands, with its exit code, even if a caller cleared it since.
  if (oneErrorPerProcess && errorWritten) {
    process.exitCode = writtenExitCode;
    return true;
  }
  // A broken `toErrorJson` (wrong shape, nothing, or a loop) must not cost the error its code and
  // message, so report the error itself instead.
  const line = `${terminalSafeJson(contractJson(json) ?? JSON.stringify(errorJsonOf(error)))}\n`;
  process.exitCode = process.exitCode ?? exitCodeOf(error);
  writtenExitCode = process.exitCode;
  errorWritten = true;
  // A running spinner holds stderr back and would print its status line after the error.
  try {
    if (ux.action.running) ux.action.stop('!');
  } catch {
    // The line still goes out; only its order against the spinner's may be off.
  }
  process.stderr.write(line);
  return true;
}

/** The JSON text when it serializes to the `{ error: { code, message } }` shape, else undefined. */
function contractJson(json: unknown): string | undefined {
  try {
    // Check what is written, not the object: a `toJSON()` can change the shape.
    const text = JSON.stringify(json);
    const body = (JSON.parse(text) as { error?: { code?: unknown; message?: unknown } } | null)
      ?.error;
    if (typeof body?.code !== 'string' || typeof body.message !== 'string') return undefined;
    return text;
  } catch {
    return undefined;
  }
}

/** The error JSON shape is a contract: `{ error: { code, message, hint? } }`. */
export function errorJsonOf(error: unknown): ReturnType<typeof errorJson> {
  const text = messageOf(error);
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
    'no-banner': Flags.boolean({
      description: 'Hide the welcome banner. FULLSTORY_NO_BANNER does the same.',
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

  /** fetch that sends the CLI's User-Agent. Use it for every request to Fullstory. */
  protected get fetchWithUserAgent(): FetchLike {
    const userAgent = this.userAgent;
    return (input, init) => {
      const headers = new Headers(init?.headers);
      if (!headers.has('User-Agent')) headers.set('User-Agent', userAgent);
      return globalThis.fetch(input, { ...init, headers });
    };
  }

  /** Sent with every request so Fullstory can tell CLI traffic, and which agent ran it, apart. */
  protected get userAgent(): string {
    // A header holds only visible ASCII, so the rest of an agent's name is left out.
    const agent = this.outputMode.agent?.replace(/[^\x21-\x7e]/g, '');
    return [
      `fullstory-cli/${this.config.version}`,
      `node/${process.versions.node}`,
      process.platform,
      ...(agent ? [`agent/${agent}`] : []),
    ].join(' ');
  }

  /** FULLSTORY_API_URL receives the credential, so it must not be plain HTTP off this machine. */
  protected apiUrlOverride(): string | undefined {
    // Trimmed like the key and the org. A space would end up inside every request URL.
    const override = process.env[EnvVar.ApiUrl]?.trim();
    if (override && !isSafeApiUrl(override)) {
      this.error(unsafeApiUrl.message, {
        exit: ExitCode.Usage,
        suggestions: [unsafeApiUrl.hint],
      });
    }
    return override || undefined;
  }

  /** Error JSON goes to stderr so stdout only ever holds a successful result. */
  protected override async catch(error: Interfaces.CommandError): Promise<unknown> {
    // `finally` gets the error too, but a falsy one (`throw undefined`) would read as success.
    // `this.exit(0)` throws as well, and is not a failure.
    this.failed = !(error instanceof Errors.ExitError && error.oclif.exit === 0);
    if (!this.jsonEnabled()) {
      // oclif prints a stack trace for errors it doesn't know. Ours carry a message and a hint.
      if (error instanceof FullstoryError) {
        const hint = error.hint && printableLines(error.hint);
        return super.catch(
          new Errors.CLIError(printableLines(error.message), {
            exit: error.exitCode,
            ...(hint && { suggestions: [hint] }),
          }),
        );
      }
      return super.catch(textSafe(error));
    }
    // Handled here, so oclif must not warn that the command never parsed its arguments.
    this.parsed = true;
    if (!writeErrorJson(error, this.errorJsonFor(error))) throw error;
    return undefined;
  }

  /** `toErrorJson`, or nothing when it throws, so the error is reported as itself. */
  private errorJsonFor(error: unknown): unknown {
    try {
      return this.toErrorJson(error);
    } catch {
      return undefined;
    }
  }

  /**
   * Starts the update check now, so it runs alongside the command instead of after it, then shows
   * the welcome banner to a person at a terminal.
   */
  override async init(): Promise<void> {
    await super.init();
    // The update check runs while the terminal answers the banner's queries.
    this.startUpdateCheck();
    const showBanner = shouldShowBanner({
      env: process.env,
      mode: this.outputMode,
      terminal: this.terminal,
      stderrIsTTY: Boolean(process.stderr.isTTY),
      argv: this.argv,
    });
    if (showBanner) await printBanner({ version: this.config.version });
  }

  protected override async finally(error: Error | undefined): Promise<unknown> {
    if (this.failed) {
      // After a failure, show the error right away and without a notice above it.
      await this.updateCheck?.retryLater();
    } else {
      const notice = await this.updateNotice();
      if (notice) {
        process.stderr.write(`${notice}\n`);
        await recordNotice(this.config.cacheDir);
      }
    }
    return super.finally(error);
  }

  // Text output can hold server text, which must not retitle, clear or move around the terminal.
  override log(message = '', ...args: unknown[]): void {
    super.log(printableLines(format(message, ...args)));
  }

  /** oclif drops warnings in JSON mode. Keep them: stderr never holds the result. */
  override warn(input: string | Error): string | Error {
    Errors.warn(typeof input === 'string' ? printableLines(input) : printableCopy(input));
    return input;
  }

  /** Same as `warn`: stderr output stays on in JSON mode. */
  override logToStderr(message = '', ...args: unknown[]): void {
    process.stderr.write(`${printableLines(format(message, ...args))}\n`);
  }

  /** Colors only help a person reading JSON in a terminal. */
  protected override logJson(json: unknown): void {
    if (this.outputMode.agent || !this.terminal.stdoutIsTTY) {
      process.stdout.write(`${terminalSafeJson(JSON.stringify(json, null, 2))}\n`);
      return;
    }
    // Colors are 7-bit escape sequences, so this only touches characters inside JSON strings.
    ux.stdout(
      terminalSafeJson(ux.colorizeJson(json, { pretty: true, theme: this.config.theme?.json })),
    );
  }

  /**
   * The error JSON shape is a contract: `{ error: { code, message, hint? } }`. An override that
   * returns another shape, or throws, gets the error's own JSON instead.
   */
  protected override toErrorJson(error: unknown): unknown {
    return errorJsonOf(error);
  }

  /** Placeholder until a command's real implementation lands. */
  protected notImplemented(): never {
    const command = this.id?.replaceAll(':', ' ') ?? 'This command';
    this.error(`"${command}" is not implemented yet.`, { exit: ExitCode.Unexpected });
  }

  private failed = false;

  private updateCheck:
    | {
        notice: Promise<string | undefined>;
        abort: (reason: string) => void;
        retryLater: () => Promise<void>;
      }
    | undefined;

  private startUpdateCheck(): void {
    if (!shouldCheckForUpdates(process.env, this.outputMode, this.terminal, this.config.version)) {
      return;
    }
    const controller = new AbortController();
    // The notice waits until the command finishes, so it never lands in the middle of its output.
    const notice = runUpdateCheck({
      cacheDir: this.config.cacheDir,
      packageName: this.config.name,
      currentVersion: this.config.version,
      signal: controller.signal,
    });
    this.updateCheck = {
      notice,
      abort: (reason: string) => controller.abort(reason),
      retryLater: async () => {
        controller.abort(retryLater);
        // The abort stops the fetch, not file I/O. Never hold the error back for long.
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise(resolve => {
          timer = setTimeout(resolve, updateCheckGraceMs);
        });
        await Promise.race([notice, late]);
        clearTimeout(timer);
      },
    };
  }

  /** The notice, if the check finishes within a short grace period after the command. */
  private async updateNotice(): Promise<string | undefined> {
    if (!this.updateCheck) return undefined;
    const tooLate = Symbol('too late');
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<typeof tooLate>(resolve => {
      timer = setTimeout(() => resolve(tooLate), updateCheckGraceMs);
    });
    const notice = await Promise.race([this.updateCheck.notice, late]);
    clearTimeout(timer);
    if (notice !== tooLate) return notice;
    // npm is slow: stop waiting and show what the cache already knows.
    this.updateCheck.abort(tooSlow);
    // An aborted fetch can still hold a DNS lookup open. Exit soon even if it does; the
    // command is done, and the check only runs when stdout is a terminal, so output is written.
    setTimeout(() => process.exit(process.exitCode ?? 0), 100).unref();
    return this.updateCheck.notice;
  }
}
