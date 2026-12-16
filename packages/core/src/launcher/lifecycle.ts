import { Errors } from '@oclif/core';
import { printable, validExitCode } from './normalize-error.ts';

export type Listener = (...args: unknown[]) => void;

/** The part of a stdout or stderr stream the lifecycle touches. */
export interface OutputStream {
  write: NodeJS.WriteStream['write'];
  on(event: 'error', listener: (error: NodeJS.ErrnoException) => void): unknown;
  removeAllListeners(event: 'error'): unknown;
  isTTY?: boolean;
}

/** The part of `process` the lifecycle touches. The real `process` satisfies it. */
export interface ProcessEnv {
  stdout: OutputStream;
  stderr: OutputStream;
  exit: (code?: number | string | null) => never;
  exitCode: number | string | null | undefined;
  on(event: string, listener: Listener): unknown;
  listenerCount(event: string): number;
}

export interface LifecycleDeps {
  env: ProcessEnv;
  /** `json` or `text`, decided the way the commands decide it. */
  outputFormat(): 'json' | 'text';
  /** True once an error line has been written to stderr. */
  errorLineWritten(): boolean;
  /** Writes error JSON to stderr, sets `exitCode`, and returns false when there is nothing to report. */
  writeErrorJson(error: unknown, json: unknown): boolean;
  errorJsonOf(error: unknown): unknown;
  errorJson(code: number, message: string): unknown;
  /** A running oclif spinner holds back stdout and stderr. Stop it so the result or error gets out. */
  stopSpinner(): void;
  /** oclif's `handle()`: prints the error, then calls `env.exit`. */
  handle(error: Error): Promise<void>;
  /** Shows a crash the way a text-mode user sees it (`console.error`). */
  logError(error: unknown): void;
}

// A reader that stops early, like `fullstory --help | head`, closes stdout. A socket reader that
// leaves gives a reset instead of EPIPE.
const readerLeft = new Set(['EPIPE', 'ECONNRESET', 'ENOTCONN']);

/**
 * Everything the CLI does with the process around a command: waiting for output to drain before
 * exiting, Ctrl-C, readers that leave, and crashes outside the command's own flow. All of it goes
 * through `deps.env`, and the state lives in the returned object, so a test gets a fresh, fake one.
 */
export function createLifecycle(deps: LifecycleDeps) {
  const { env } = deps;
  let draining = false;
  let crashing = false;
  /** Set while oclif prints a failure, so a later crash doesn't print a second error. */
  let handlingError = false;
  let writeStdout: OutputStream['write'] = env.stdout.write.bind(env.stdout);

  /** process.exit drops whatever a slow reader hasn't taken from a pipe yet. Wait for both streams. */
  function outputDrained(): Promise<unknown> {
    deps.stopSpinner();
    draining = true;
    return Promise.all([
      new Promise<void>(resolve => writeStdout('', () => resolve())),
      new Promise<void>(resolve => env.stderr.write('', () => resolve())),
    ]);
  }

  function exitAfterOutput(code: number): void {
    // Set it now: if the reader closes stdout first, that exit uses this code.
    env.exitCode = code;
    // A crash reported while draining wins over an earlier exit(0).
    outputDrained().then(() => env.exit(env.exitCode || code));
  }

  /** From here on a crash must not print over or replace this error. `this.exit(0)` is a success. */
  function startedHandling(error: unknown): void {
    handlingError = !(error instanceof Errors.ExitError && error.oclif.exit === 0);
  }

  /** oclif's handle() prints the error, then calls process.exit at once. Let it drain first. */
  async function handleAfterOutput(error: Error): Promise<void> {
    startedHandling(error);
    await outputDrained();
    const exit = env.exit;
    env.exit = (code?: number | string | null) => {
      env.exit = exit;
      exitAfterOutput(Number(code ?? 0));
      return undefined as never;
    };
    await deps.handle(printable(error));
  }

  // Ctrl-C exits 130 with the error JSON for callers that parse it. A command that handles Ctrl-C
  // itself adds its own listener, and this one steps aside.
  function onSigint(): void {
    if (env.listenerCount('SIGINT') > 1) return;
    deps.stopSpinner();
    const json = deps.outputFormat() === 'json';
    // Move past the ^C the terminal echoed, so what follows (or the prompt) starts on its own line.
    if (!json || env.stderr.isTTY) env.stderr.write('\n');
    // Ctrl-C while an error line drains: that line stays the only one, with its code.
    if (json && deps.errorLineWritten()) {
      env.exit(env.exitCode || 1);
      return;
    }
    if (json) env.stderr.write(`${JSON.stringify(deps.errorJson(130, 'Stopped with Ctrl-C.'))}\n`);
    env.exit(130);
    return;
  }

  // A crash outside the command's own flow (a stray rejected promise) still gives agents error JSON.
  function crash(error: unknown): void {
    // Report only the first crash, so the error JSON stays a single line.
    if (crashing) return;
    crashing = true;
    deps.stopSpinner();
    // The command may still be running. Nothing it prints now belongs after the crash.
    env.stdout.write = ((_chunk: unknown, encoding?: unknown, callback?: unknown) => {
      const done = typeof encoding === 'function' ? encoding : callback;
      if (typeof done === 'function') done();
      return true;
    }) as OutputStream['write'];
    try {
      reportCrash(error);
    } catch {
      // Reporting failed too (an odd value that can't become a string). Still exit as a failure.
      exitAfterOutput(Number(env.exitCode) || 1);
    }
  }

  function reportCrash(error: unknown): void {
    // `this.exit(n)` from a callback is not a crash: exit with n, unless the command already failed.
    if (error instanceof Errors.ExitError) {
      // In text mode the command's own error is still on its way out (its finally() may be awaiting).
      if (handlingError) return;
      exitAfterOutput(Number(env.exitCode) || validExitCode(error));
      return;
    }
    if (deps.outputFormat() !== 'json') {
      // The command's own error is already on its way out and will exit with its code.
      if (handlingError) return;
      // `this.error()` from a callback: show it the way oclif shows any command error.
      if (error instanceof Errors.CLIError) {
        error.oclif.exit = validExitCode(error);
        // If an exit is already waiting for output, it leaves with this code instead of 0.
        env.exitCode = error.oclif.exit;
        void handleAfterOutput(error);
        return;
      }
      deps.logError(error);
      // Keep a failure code the command already set (`this.error(..., { exit: 3 })`).
      const code = env.exitCode;
      exitAfterOutput(typeof code === 'number' && code >= 1 && code <= 255 ? code : 1);
      return;
    }
    // The command already reported its error (a late rejection after it failed): keep that line last.
    if (env.exitCode) {
      exitAfterOutput(Number(env.exitCode));
      return;
    }
    // A 0 left by `this.exit(0)` is no reason to hide this failure.
    env.exitCode = undefined;
    deps.writeErrorJson(error, deps.errorJsonOf(error));
    exitAfterOutput(Number(env.exitCode ?? 1));
  }

  /**
   * Registers the listeners, in the order the CLI has always had them: readers that leave, Ctrl-C,
   * then crashes. Call it before oclif loads, so its own stdout error listener is the one removed.
   */
  function install(): void {
    // oclif's own stdout listener throws for the errors a leaving reader causes, so it goes.
    env.stdout.removeAllListeners('error');
    writeStdout = env.stdout.write.bind(env.stdout);
    env.stdout.on('error', error => {
      // Any other write error (a full disk, a file size limit) means the result is lost: fail loudly.
      if (!readerLeft.has(error.code ?? '')) throw error;
      // While draining before an exit, the drain's own callback exits with the right code.
      if (draining) return;
      // Exit quietly, with the code the command already set, so a failure piped into head still fails.
      env.exit(env.exitCode ?? 0);
      return;
    });
    // A stderr reader that left (`2> >(head -1)`) is no reason to fail or change the exit code.
    env.stderr.on('error', error => {
      if (!readerLeft.has(error.code ?? '')) throw error;
    });
    env.on('SIGINT', onSigint);
    env.on('uncaughtException', crash);
    env.on('unhandledRejection', crash);
  }

  return { install, outputDrained, exitAfterOutput, startedHandling, handleAfterOutput };
}

export type Lifecycle = ReturnType<typeof createLifecycle>;
