// Preloaded with --import: an error with exit 256 from outside any command.
import { Config, Errors } from '@oclif/core';

Config.prototype.runCommand = async () => {
  throw new Errors.CLIError('Outside failure.', { exit: 256 });
};
