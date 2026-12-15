// Preloaded with --import: a command prints 1 MB, a stray rejection lands, and then the command
// fails on its own while that output is still draining.
import { Command } from '@oclif/core';

Command.prototype.init = async function () {
  process.stdout.write('z'.repeat(1_000_000));
  setTimeout(() => Promise.reject(new Error('late reject')), 5);
  await new Promise(resolve => setTimeout(resolve, 40));
  this.error('main failed', { exit: 5 });
};
setTimeout(() => {}, 5_000);
