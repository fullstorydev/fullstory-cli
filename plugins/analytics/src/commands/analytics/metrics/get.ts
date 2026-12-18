import { ExitCode, OrgCommand } from '@fullstory/cli-core';
import { Args } from '@oclif/core';
import { getMetric, type MetricDetails } from '../../../capabilities/metrics.ts';
import { textInput } from '../../../flags.ts';
import { renderMetric } from '../../../render.ts';

export default class MetricsGet extends OrgCommand {
  static override summary = 'Show a saved metric and its spec.';

  static override description =
    'The spec is in the format compute --file and create --file take, so you can change it and save it as a new metric.';

  static override examples = [
    '<%= config.bin %> analytics metrics get Hk3mPq8sT2vW',
    '<%= config.bin %> analytics metrics get Hk3mPq8sT2vW --json | jq .spec > spec.json',
  ];

  static override args = {
    id: Args.string({ description: 'Saved metric ID', required: true }),
  };

  async run(): Promise<MetricDetails> {
    const { args, flags } = await this.parse(MetricsGet);
    const { id } = textInput(args);
    if (!id) {
      this.error('Pass a saved metric ID.', {
        exit: ExitCode.Usage,
        suggestions: ['Find one with fullstory analytics metrics list --search <name>.'],
      });
    }
    const context = await this.resolveOrgContext(flags);
    const metric = await this.backendsFor(context).run(getMetric, { id });
    this.log(renderMetric(metric));
    return metric;
  }
}
