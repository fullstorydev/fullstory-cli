import { ExitCode, OrgCommand } from '@fullstory/cli-core';
import { Args } from '@oclif/core';
import { listMetrics, type MetricSummary } from '../../../capabilities/metrics.ts';
import { renderMetric } from '../../../render.ts';

export default class MetricsGet extends OrgCommand {
  static override summary = 'Show a saved metric.';

  static override args = {
    id: Args.string({ description: 'Saved metric ID', required: true }),
  };

  async run(): Promise<MetricSummary> {
    const { args, flags } = await this.parse(MetricsGet);
    const context = await this.resolveOrgContext(flags);
    const { metrics } = await this.backendsFor(context).run(listMetrics, { id: args.id });
    const metric = metrics[0];
    if (!metric) {
      this.error(`No metric ${args.id} in this org.`, {
        exit: ExitCode.Usage,
        suggestions: ['Find one with: fullstory analytics metrics list --search <name>'],
      });
    }
    this.log(renderMetric(metric));
    return metric;
  }
}
