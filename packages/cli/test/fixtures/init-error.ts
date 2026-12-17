// Preloaded with --import: every command fails in init() with the exit code in INIT_EXIT.
import { Command, Errors } from '@oclif/core';

// init is protected, so reach it through a looser type.
const prototype = Command.prototype as unknown as { init(): Promise<void> };
prototype.init = async () => {
  throw new Errors.CLIError('Init failed.', { exit: Number(process.env.INIT_EXIT) });
};
