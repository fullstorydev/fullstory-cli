// Preloaded with --import: a command error with an exit code that would wrap to 0.
import { Errors } from '@oclif/core';

setTimeout(() => {
  throw new Errors.CLIError('Callback failed.', { exit: 256 });
}, 50);
setTimeout(() => {}, 5_000);
