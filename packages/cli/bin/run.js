#!/usr/bin/env node
import {
  BaseCommand,
  echoesArgv,
  errorJson,
  errorJsonOf,
  errorLineWritten,
  processOutputFormat,
  redactFlagValues,
  writeErrorJson,
  writeOneErrorPerProcess,
} from '@fullstory/cli-core';
import { Command, Errors, handle, run, ux } from '@oclif/core';

/** A running oclif spinner holds back stdout and stderr. Stop it so the result or error gets out. */
function stopSpinner() {
  try {
    ux.action.stop('!');
  } catch {}
}

// A reader that stops early, like `fullstory --help | head`, closes stdout. Exit quietly, with
// the exit code the command already set, so a failure piped into head still fails. A socket reader
// that leaves gives a reset instead of EPIPE. oclif's own listener throws for those, so it goes.
const readerLeft = new Set(['EPIPE', 'ECONNRESET', 'ENOTCONN']);
let draining = false;
process.stdout.removeAllListeners('error');
process.stdout.on('error', error => {
  // Any other write error (a full disk, a file size limit) means the result is lost: fail loudly.
  if (!readerLeft.has(error.code)) throw error;
  // While draining before an exit, the drain's own callback exits with the right code.
  if (draining) return;
  process.exit(process.exitCode ?? 0);
});
const writeStdout = process.stdout.write.bind(process.stdout);
// A stderr reader that left (`2> >(head -1)`) is no reason to fail or change the exit code.
process.stderr.on('error', error => {
  if (!readerLeft.has(error.code)) throw error;
});

// process.exit drops whatever a slow reader hasn't taken from a pipe yet. Wait for both streams.
function outputDrained() {
  stopSpinner();
  draining = true;
  return Promise.all([
    new Promise(resolve => writeStdout('', () => resolve())),
    new Promise(resolve => process.stderr.write('', () => resolve())),
  ]);
}

function exitAfterOutput(code) {
  // Set it now: if the reader closes stdout first, that exit uses this code.
  process.exitCode = code;
  // A crash reported while draining wins over an earlier exit(0).
  outputDrained().then(() => process.exit(process.exitCode || code));
}

// Ctrl-C exits 130 with the error JSON for callers that parse it. A command that handles Ctrl-C
// itself adds its own listener, and this one steps aside.
process.on('SIGINT', () => {
  if (process.listenerCount('SIGINT') > 1) return;
  stopSpinner();
  const json = processOutputFormat() === 'json';
  // Move past the ^C the terminal echoed, so what follows (or the prompt) starts on its own line.
  if (!json || process.stderr.isTTY) process.stderr.write('\n');
  // Ctrl-C while an error line drains: that line stays the only one, with its code.
  if (json && errorLineWritten()) process.exit(process.exitCode || 1);
  if (json) process.stderr.write(`${JSON.stringify(errorJson(130, 'Stopped with Ctrl-C.'))}\n`);
  process.exit(130);
});

// A crash outside the command's own flow (a stray rejected promise) still gives agents error JSON.
let crashing = false;
function crash(error) {
  // Report only the first crash, so the error JSON stays a single line.
  if (crashing) return;
  crashing = true;
  stopSpinner();
  // The command may still be running. Nothing it prints now belongs after the crash.
  process.stdout.write = (_chunk, encoding, callback) => {
    (typeof encoding === 'function' ? encoding : callback)?.();
    return true;
  };
  try {
    reportCrash(error);
  } catch {
    // Reporting failed too (an odd value that can't become a string). Still exit as a failure.
    exitAfterOutput(process.exitCode || 1);
  }
}

function reportCrash(error) {
  // `this.exit(n)` from a callback is not a crash: exit with n, unless the command already failed.
  if (error instanceof Errors.ExitError) {
    // In text mode the command's own error is still on its way out (its finally() may be awaiting).
    if (handlingError) return;
    return exitAfterOutput(process.exitCode || validExitCode(error));
  }
  if (processOutputFormat() !== 'json') {
    // The command's own error is already on its way out and will exit with its code.
    if (handlingError) return;
    // `this.error()` from a callback: show it the way oclif shows any command error.
    if (error instanceof Errors.CLIError) {
      error.oclif.exit = validExitCode(error);
      process.exitCode = error.oclif.exit;
      return handleAfterOutput(error);
    }
    console.error(error);
    // Keep a failure code the command already set (`this.error(..., { exit: 3 })`).
    const code = process.exitCode;
    return exitAfterOutput(Number.isInteger(code) && code >= 1 && code <= 255 ? code : 1);
  }
  // The command already reported its error (a late rejection after it failed): keep that line last.
  if (process.exitCode) return exitAfterOutput(process.exitCode);
  // A 0 left by `this.exit(0)` is no reason to hide this failure.
  process.exitCode = undefined;
  writeErrorJson(error, errorJsonOf(error));
  exitAfterOutput(process.exitCode ?? 1);
}

/** Set while oclif prints a failure, so a later crash doesn't print a second error. */
let handlingError = false;

/** oclif's handle() prints the error, then calls process.exit at once. Let it drain first. */
async function handleAfterOutput(error) {
  // `this.exit(0)` is a success: a crash after it still gets reported.
  handlingError = !(error instanceof Errors.ExitError && error.oclif.exit === 0);
  await outputDrained();
  const exit = process.exit;
  process.exit = code => {
    process.exit = exit;
    exitAfterOutput(code ?? 0);
  };
  await handle(printable(error));
}

/**
 * oclif's text printer maps `suggestions` and walks `cause` as is: `suggestions` that isn't a list, or a
 * looping cause, would replace the message with a TypeError or hang. Drop what it can't read.
 */
function printable(error) {
  const seen = new Set();
  for (let link = error; link && typeof link === 'object' && !seen.has(link); link = link.cause) {
    seen.add(link);
    let suggestions;
    let cause;
    try {
      ({ suggestions, cause } = link);
    } catch {
      break;
    }
    const valid = Array.isArray(suggestions) && suggestions.every(line => typeof line === 'string');
    if (suggestions !== undefined && !valid) {
      const lines = Array.isArray(suggestions)
        ? suggestions.filter(line => typeof line === 'string')
        : [];
      redefine(link, 'suggestions', lines.length ? lines : undefined);
    }
    if (cause !== undefined && (cause === null || typeof cause !== 'object' || seen.has(cause))) {
      redefine(link, 'cause', undefined);
    }
  }
  return error;
}

/** A frozen or exotic error can't be changed: print what oclif can. */
function redefine(target, key, value) {
  try {
    Object.defineProperty(target, key, { value, writable: true });
  } catch {}
}

/**
 * A code outside 1-255 would wrap or hide the failure (256 exits 0), so it counts as unexpected.
 * Only `this.exit(0)` may end with 0.
 */
function validExitCode(error) {
  const code = error.oclif.exit;
  const lowest = error instanceof Errors.ExitError ? 0 : 1;
  return Number.isInteger(code) && code >= lowest && code <= 255 ? code : 1;
}
writeOneErrorPerProcess();
process.on('uncaughtException', crash);
process.on('unhandledRejection', crash);

// Built-in commands don't extend BaseCommand. `version --json` errors get the same shape this way,
// instead of oclif's dump of argv and config.
Command.prototype.toErrorJson = errorJsonOf;
// They pick text or JSON the same way too: `version | cat` prints JSON.
const flagJsonEnabled = Command.prototype.jsonEnabled;
Command.prototype.jsonEnabled = function () {
  // BaseCommand decides for itself and calls this for the bare --json flag.
  if (this instanceof BaseCommand || !this.ctor.enableJsonFlag) return flagJsonEnabled.call(this);
  return flagJsonEnabled.call(this) || processOutputFormat() === 'json';
};
// Their JSON errors go to stderr too, so stdout only ever holds a result.
const textCatch = Command.prototype.catch;
Command.prototype.catch = async function (error) {
  // oclif's text path uses the code as is, and 1.5 or 'x' would throw over the real message.
  if (error instanceof Errors.CLIError) error.oclif.exit = validExitCode(error);
  if (!this.jsonEnabled()) {
    // From here on a crash must not print over or replace this error.
    handlingError = !(error instanceof Errors.ExitError && error.oclif.exit === 0);
    return textCatch.call(this, error);
  }
  // Handled here, so oclif must not warn that the command never parsed its arguments.
  this.parsed = true;
  // A throwing `toErrorJson` gives nothing, so the error is reported as itself.
  let json;
  try {
    json = this.toErrorJson(error);
  } catch {}
  if (!writeErrorJson(error, json)) throw error;
};

try {
  await run(process.argv.slice(2), import.meta.url);
  // oclif's flush() gives up after 10 s and throws; a slow reader can take longer.
  await outputDrained();
  // A failure set the exit code (in JSON mode its line is already out). Exit now, so an open handle
  // or a late rejection can't delay the exit or add a second error line.
  if (process.exitCode) exitAfterOutput(process.exitCode);
} catch (error) {
  if (error instanceof Errors.CLIError) error.oclif.exit = validExitCode(error);
  // Errors from any command, built-ins included, echo unknown flags back; hide their values.
  try {
    if (echoesArgv(error)) error.message = redactFlagValues(error.message);
  } catch {
    // Some errors (a fetch timeout's DOMException) have a read-only message. Show it as is.
  }
  // `help bogus` throws oclif's own "Command bogus not found." Report it like an unknown command.
  const helpNotFound = /^Command (.+) not found\.$/.exec(error?.message ?? '');
  if (error instanceof Errors.CLIError && helpNotFound) {
    error.message = `"${helpNotFound[1].replaceAll(':', ' ')}" is not a fullstory command.`;
    error.suggestions = ['Run fullstory --help to see the commands.'];
    error.oclif.exit = 2;
  }
  // Parse errors are usage errors, including the ones built-ins throw without an exit code.
  if (error instanceof Errors.CLIError && 'parse' in error) error.oclif.exit = 2;
  // After a parse error like `help bogus --x`, showing help for `bogus` would throw again and exit 1.
  if (error?.parse?.input?.context?.id === 'help') error.showHelp = false;
  // Errors outside a command (`help bogus`, a built-in's parse error) follow the output rules too.
  if (!(error instanceof Errors.ExitError) && processOutputFormat() === 'json') {
    // oclif's catch may have set 1 already; the code decided above wins.
    process.exitCode = undefined;
    writeErrorJson(error, errorJsonOf(error));
    exitAfterOutput(process.exitCode ?? 1);
  } else {
    await handleAfterOutput(error instanceof Error ? error : new Error(String(error)));
  }
}
