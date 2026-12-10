import { OrgCommand } from '@fullstory/cli-core';

export default class SessionsList extends OrgCommand {
  static override summary = 'List sessions that match a filter.';

  async run(): Promise<void> {
    const { flags } = await this.parse(SessionsList);
    await this.resolveOrgContext(flags);
    this.notImplemented();
  }
}
