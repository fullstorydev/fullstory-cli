// Preloaded with --import: a command prints 1 MB and fails with exit 5; Ctrl-C arrives while
// that output is still draining.
import { Command } from '@oclif/core';

Command.prototype.init = async function () {
  process.stdout.write('z'.repeat(1_000_000));
  setTimeout(() => process.kill(process.pid, 'SIGINT'), 100);
  this.error('main failed', { exit: 5 });
};
setTimeout(() => {}, 5_000);
