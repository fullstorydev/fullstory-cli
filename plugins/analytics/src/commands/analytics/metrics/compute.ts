import { BaseCommand } from '@fullstory/cli-core';
import { Args } from '@oclif/core';

export default class MetricsCompute extends BaseCommand {
  static override summary = 'Compute a saved metric.';

  static override args = {
    id: Args.string({ description: 'Saved metric ID', required: true }),
  };

  async run(): Promise<void> {
    await this.parse(MetricsCompute);
    this.notImplemented();
  }
}
