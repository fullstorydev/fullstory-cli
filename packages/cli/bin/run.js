#!/usr/bin/env node
import { execute } from '@oclif/core';

// A reader that stops early, like `fullstory --help | head`, closes the pipe. Exit quietly, with
// the exit code the command already set, so a failure piped into head still fails.
process.stdout.on('error', error => {
  if (error.code === 'EPIPE') process.exit(process.exitCode ?? 0);
  throw error;
});

await execute({ dir: import.meta.url });
