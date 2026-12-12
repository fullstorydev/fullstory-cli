import { BaseCommand } from '@fullstory/cli-core';

export default class SessionsList extends BaseCommand {
  static override summary = 'List sessions that match a filter.';

  async run(): Promise<void> {
    await this.parse(SessionsList);
    this.notImplemented();
  }
}
