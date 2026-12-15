import { Errors, type Hook } from '@oclif/core';
import { writeErrorJson } from './base-command.ts';
import { ExitCode } from './exit-codes.ts';
import { errorJson, processOutputFormat } from './output.ts';

/** Prints a usage error the way Fullstory commands do, as JSON on stderr or as text. */
function usageError(message: string, hint: string): void {
  if (processOutputFormat() === 'json') {
    // Through the shared writer, so an earlier crash line stays the only one.
    writeErrorJson({ exitCode: ExitCode.Usage }, errorJson(ExitCode.Usage, message, hint));
    return;
  }
  throw new Errors.CLIError(message, { exit: ExitCode.Usage, suggestions: [hint] });
}

/** Unknown commands follow the same output contract as real ones. */
export const commandNotFound: Hook<'command_not_found'> = async function (options) {
  // With a space separator the id can include flags and their values after the unknown word.
  // Stop at the first flag so a value (maybe a secret) is never echoed.
  const words = options.id.split(/[: ]/).filter(Boolean);
  const firstFlag = words.findIndex(word => word.startsWith('-'));
  const typed = firstFlag === -1 ? words : words.slice(0, firstFlag);
  const command = typed.join(' ');
  // `sessions bogus` points at the help for `sessions`, the longest topic typed.
  let topicLength = typed.length;
  while (topicLength > 0 && !this.config.findTopic(typed.slice(0, topicLength).join(':'))) {
    topicLength--;
  }
  const helpFor = [this.config.bin, ...typed.slice(0, topicLength)].join(' ');
  const hint = `Run ${helpFor} --help to see the commands.`;
  // `fullstory --json sessions list` reaches here with no command name, `fullstory ""` too.
  if (!command && firstFlag !== -1) return usageError('Flags go after the command name.', hint);
  if (!command) return usageError('The command name is empty.', hint);
  return usageError(`"${command}" is not a ${this.config.bin} command.`, hint);
};

/**
 * `fullstory sessions --json list` would show the help for `sessions` and exit 0 without running
 * anything. Make it a usage error instead. `fullstory sessions` and `sessions --help` still show help.
 */
export const flagsBeforeCommand: Hook<'init'> = async function ({ id, argv }) {
  if (!id || this.config.findCommand(id) || !this.config.findTopic(id)) return;
  if (argv.some(word => word === '--help' || word === '-h')) return;
  const firstFlag = argv.findIndex(word => word.startsWith('-'));
  if (firstFlag === -1 || argv.slice(firstFlag).every(word => word.startsWith('-'))) return;
  const topic = id.replaceAll(':', ' ');
  usageError(
    'Flags go after the command name.',
    `Run ${this.config.bin} ${topic} --help to see the commands.`,
  );
  // JSON mode printed the error; stop before oclif shows the topic help.
  this.exit(ExitCode.Usage);
};
