#!/usr/bin/env node
import { echoesArgv, errorJsonOf, redactFlagValues } from '@fullstory/cli-core';
import { Command, Errors, flush, handle, run } from '@oclif/core';

// A reader that stops early, like `fullstory --help | head`, closes the pipe. Exit quietly, with
// the exit code the command already set, so a failure piped into head still fails.
process.stdout.on('error', error => {
  if (error.code === 'EPIPE') process.exit(process.exitCode ?? 0);
  throw error;
});

// Built-in commands don't extend BaseCommand. `version --json` errors get the same shape this way,
// instead of oclif's dump of argv and config.
Command.prototype.toErrorJson = errorJsonOf;

try {
  await run(process.argv.slice(2), import.meta.url);
  await flush();
} catch (error) {
  // Errors from any command, built-ins included, echo unknown flags back; hide their values.
  try {
    if (echoesArgv(error)) error.message = redactFlagValues(error.message);
  } catch {
    // Some errors (a fetch timeout's DOMException) have a read-only message. Show it as is.
  }
  // Parse errors are usage errors, including the ones built-ins throw without an exit code.
  if (error instanceof Errors.CLIError && 'parse' in error) error.oclif.exit = 2;
  // After a parse error like `help bogus --x`, showing help for `bogus` would throw again and exit 1.
  if (error?.parse?.input?.context?.id === 'help') error.showHelp = false;
  await handle(error instanceof Error ? error : new Error(String(error)));
}
