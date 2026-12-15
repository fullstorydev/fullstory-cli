// Preloaded with --import: a command error with a 500 KB message thrown from a callback.
import { Errors } from '@oclif/core';

setTimeout(() => {
  throw new Errors.CLIError(`${'m'.repeat(500_000)}END_OF_MESSAGE`, { exit: 5 });
}, 50);
setTimeout(() => {}, 5_000);
