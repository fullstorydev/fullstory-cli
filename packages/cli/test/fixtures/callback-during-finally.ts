// Preloaded with --import: a command fails with exit 5 and its finally() is slow, like the update
// check's grace. LATE picks what a callback does inside that wait.
import { Command } from '@oclif/core';

// init and finally are protected, so reach them through a looser type.
const prototype = Command.prototype as unknown as {
  init(this: Command): Promise<void>;
  finally(this: Command, error: Error | undefined): Promise<unknown>;
};
const ownFinally = prototype.finally;
prototype.finally = async function (error) {
  await new Promise(resolve => setTimeout(resolve, 100));
  return ownFinally.call(this, error);
};
prototype.init = async function () {
  setTimeout(() => {
    if (process.env.LATE === 'exit0') this.exit(0);
    if (process.env.LATE === 'exit6') this.exit(6);
    if (process.env.LATE === 'error') this.error('late error', { exit: 4 });
    if (process.env.LATE === 'throw') throw new Error('late throw');
  }, 30);
  this.error('main failed', { exit: 5 });
};
setTimeout(() => {}, 2_000);
