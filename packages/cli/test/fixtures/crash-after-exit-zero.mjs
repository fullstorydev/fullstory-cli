// Preloaded with --import: a command prints 1 MB and ends with this.exit(0); a stray rejection
// arrives while that output is still draining.
import { Command, Errors } from '@oclif/core';

Command.prototype.init = async () => {
  process.stdout.write('z'.repeat(1_000_000));
  setTimeout(() => Promise.reject(new Error('late failure')), 100);
  throw new Errors.ExitError(0);
};
setTimeout(() => {}, 5_000);
