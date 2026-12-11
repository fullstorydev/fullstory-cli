import { ExitCode, OrgCommand, readJsonObject } from '@fullstory/cli-core';
import { Args, Flags } from '@oclif/core';
import {
  computeMetricSpec,
  computeSavedMetric,
  type MetricComputation,
  type MetricSpec,
} from '../../../capabilities/metrics.ts';
import { timeRangePresets } from '../../../capabilities/shared.ts';
import { timeRangeFlags, timeRangeFrom } from '../../../flags.ts';
import { renderComputation } from '../../../render.ts';

export default class MetricsCompute extends OrgCommand {
  static override summary = 'Compute a saved metric, or a metric spec from a file.';

  static override description =
    `Pass a saved metric ID, or --file with a metric spec in the format of the v3 compute API: measures, time_range, view, and optional segments, segment_scope, compare and show.

The JSON output is the v3 compute response for both: result (measures, rows, totals) and undefined_values.`;

  static override examples = [
    '<%= config.bin %> analytics metrics compute nQ56hnS3rvT4',
    '<%= config.bin %> analytics metrics compute nQ56hnS3rvT4 --time-range past_7_days --json',
    '<%= config.bin %> analytics metrics compute --file spec.json',
    'cat spec.json | <%= config.bin %> analytics metrics compute --file -',
  ];

  static override args = {
    // stdin holds the spec for --file -, never the ID.
    id: Args.string({ description: 'Saved metric ID', ignoreStdin: true }),
  };

  static override flags = {
    file: Flags.string({
      char: 'f',
      description: 'Metric spec file. Use - to read it from stdin.',
      exclusive: ['time-range', 'from'],
    }),
    ...timeRangeFlags(timeRangePresets),
  };

  async run(): Promise<MetricComputation> {
    const { args, flags } = await this.parse(MetricsCompute);
    if (Boolean(args.id) === Boolean(flags.file)) {
      this.error('Pass a saved metric ID or --file, not both.', {
        exit: ExitCode.Usage,
        suggestions: ['See examples: fullstory analytics metrics compute --help'],
      });
    }

    const context = await this.resolveOrgContext(flags);
    const backends = this.backendsFor(context);
    const timeRange = timeRangeFrom(flags);
    const computation = flags.file
      ? await backends.run(computeMetricSpec, (await readJsonObject(flags.file)) as MetricSpec)
      : await backends.run(computeSavedMetric, {
          id: args.id ?? '',
          ...(timeRange && { timeRange }),
        });

    this.log(renderComputation(computation));
    return computation;
  }
}
