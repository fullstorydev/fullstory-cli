// Preloaded with --import: a command starts an oclif spinner, which holds back stdout and stderr,
// and never stops it. SPIN picks whether it then fails or carries on to print its result.
import { Command, ux } from '@oclif/core';

Command.prototype.init = async function () {
  ux.action.start('working');
  if (process.env.SPIN === 'error') this.error('failed while working', { exit: 5 });
};
