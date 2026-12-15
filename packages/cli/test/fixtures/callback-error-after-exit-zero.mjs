// Preloaded with --import: a command prints 1 MB and ends with this.exit(0); a callback calls
// this.error while that output is still draining.
import { Command, Errors } from '@oclif/core';

Command.prototype.init = async function () {
  process.stdout.write('z'.repeat(1_000_000));
  setTimeout(() => this.error('late callback error', { exit: 3 }), 100);
  throw new Errors.ExitError(0);
};
setTimeout(() => {}, 5_000);
