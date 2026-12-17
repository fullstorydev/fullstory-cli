// Preloaded with --import: a command starts an oclif spinner, which holds back stdout and stderr,
// and never stops it. SPIN picks what happens next: it fails, it fails with a spinner whose stop()
// throws, it gets Ctrl-C, a callback throws, or it carries on to print its result.
import { Command, ux } from '@oclif/core';

// init is protected, so reach it through a looser type.
const prototype = Command.prototype as unknown as { init(this: Command): Promise<void> };
prototype.init = async function () {
  ux.action.start('working');
  if (process.env.SPIN === 'stop-throws') {
    const stop = ux.action.stop.bind(ux.action);
    ux.action.stop = (...args) => {
      stop(...args);
      throw new Error('stop broke');
    };
  }
  if (process.env.SPIN === 'error' || process.env.SPIN === 'stop-throws') {
    this.error('failed while working', { exit: 5 });
  }
  if (process.env.SPIN === 'sigint') {
    process.kill(process.pid, 'SIGINT');
    await new Promise(resolve => setTimeout(resolve, 5_000));
  }
  if (process.env.SPIN === 'callback') {
    setTimeout(() => {
      throw new Error('late failure');
    }, 20);
    await new Promise(resolve => setTimeout(resolve, 5_000));
  }
};
