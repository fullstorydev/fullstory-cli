// Preloaded with --import: a command prints 1 MB and fails with exit 5; Ctrl-C arrives while
// that output is still draining. STDERR_TTY=1 makes stderr claim to be a terminal at that moment.
import { Command } from '@oclif/core';

Command.prototype.init = async function () {
  process.stdout.write('z'.repeat(1_000_000));
  setTimeout(() => {
    if (process.env.STDERR_TTY) process.stderr.isTTY = true;
    process.kill(process.pid, 'SIGINT');
  }, 100);
  this.error('main failed', { exit: 5 });
};
setTimeout(() => {}, 5_000);
