// Preloaded with --import: a command error thrown from a callback, outside the command's own flow.
import { Errors } from '@oclif/core';

setTimeout(() => {
  throw new Errors.CLIError('Callback failed.', { exit: 5, suggestions: ['Retry later.'] });
}, 50);
setTimeout(() => {}, 5_000);
