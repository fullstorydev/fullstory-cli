// Preloaded with --import: every command fails in init() with the exit code in INIT_EXIT.
import { Command, Errors } from '@oclif/core';

Command.prototype.init = async () => {
  throw new Errors.CLIError('Init failed.', { exit: Number(process.env.INIT_EXIT) });
};
