import { Command } from '@oclif/core';
import { ExitCode } from './exit-codes.ts';

/** Every Fullstory command extends this so flags and errors behave the same everywhere. */
export abstract class BaseCommand extends Command {
  static override enableJsonFlag = true;

  /** Placeholder until a command's real implementation lands. */
  protected notImplemented(): never {
    const command = this.id?.replaceAll(':', ' ') ?? 'This command';
    this.error(`"${command}" is not implemented yet.`, { exit: ExitCode.Unexpected });
  }
}
