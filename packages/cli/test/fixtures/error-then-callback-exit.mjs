// Preloaded with --import: a command prints 1 MB and fails with exit 5; a callback calls
// this.exit(LATE_EXIT) while that output is still draining.
import { Command } from '@oclif/core';

Command.prototype.init = async function () {
  process.stdout.write('z'.repeat(1_000_000));
  setTimeout(() => this.exit(Number(process.env.LATE_EXIT)), 20);
  this.error('the message', { exit: 5 });
};
setTimeout(() => {}, 5_000);
