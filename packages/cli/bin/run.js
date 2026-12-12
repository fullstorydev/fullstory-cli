#!/usr/bin/env node
import { errorJsonOf, redactFlagValues } from '@fullstory/cli-core';
import { Command, flush, handle, run } from '@oclif/core';

// A reader that stops early, like `fullstory --help | head`, closes the pipe. Exit quietly, with
// the exit code the command already set, so a failure piped into head still fails.
process.stdout.on('error', error => {
  if (error.code === 'EPIPE') process.exit(process.exitCode ?? 0);
  throw error;
});

// Built-in commands (version, help, autocomplete) don't extend BaseCommand. Give their --json
// errors the same shape, instead of oclif's dump of argv and config.
Command.prototype.toErrorJson = errorJsonOf;

try {
  await run(process.argv.slice(2), import.meta.url);
  await flush();
} catch (error) {
  // Unknown flags and commands are echoed back; keep a mistyped secret out of the message.
  if (error instanceof Error) error.message = redactFlagValues(error.message);
  await handle(error instanceof Error ? error : new Error(String(error)));
}
