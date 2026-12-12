import { BaseCommand } from '@fullstory/cli-core';

export default class Setup extends BaseCommand {
  static override summary = 'Install Fullstory in the current project.';

  async run(): Promise<void> {
    await this.parse(Setup);
    this.notImplemented();
  }
}
