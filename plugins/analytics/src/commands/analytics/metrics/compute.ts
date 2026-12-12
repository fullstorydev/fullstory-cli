import { OrgCommand } from '@fullstory/cli-core';
import { Args } from '@oclif/core';

export default class MetricsCompute extends OrgCommand {
  static override summary = 'Compute a saved metric.';

  static override args = {
    id: Args.string({ description: 'Saved metric ID', required: true }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(MetricsCompute);
    await this.resolveOrgContext(flags);
    this.notImplemented();
  }
}
