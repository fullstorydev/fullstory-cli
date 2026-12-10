import { Errors, type Hook } from '@oclif/core';
import { ExitCode } from './exit-codes.ts';
import { currentTerminal, errorJson, resolveOutputMode } from './output.ts';

/** Unknown commands follow the same output contract as real ones. */
export const commandNotFound: Hook<'command_not_found'> = async function (options) {
  // With a space separator the id can include flags and their values after the unknown word.
  // Stop at the first flag so a value (maybe a secret) is never echoed.
  const words = options.id.split(/[: ]/).filter(Boolean);
  const firstFlag = words.findIndex(word => word.startsWith('-'));
  const command = (firstFlag === -1 ? words : words.slice(0, firstFlag)).join(' ');
  const message = `"${command}" is not a ${this.config.bin} command.`;
  const hint = `Run ${this.config.bin} --help to see the commands.`;
  const jsonFlag = process.argv.slice(2).includes('--json');

  if (resolveOutputMode(process.env, currentTerminal(), jsonFlag).format === 'json') {
    process.exitCode = ExitCode.Usage;
    process.stderr.write(`${JSON.stringify(errorJson(ExitCode.Usage, message, hint))}\n`);
    return;
  }
  throw new Errors.CLIError(message, { exit: ExitCode.Usage, suggestions: [hint] });
};
