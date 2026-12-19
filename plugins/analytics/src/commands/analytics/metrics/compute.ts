import { ExitCode, OrgCommand, textInput } from '@fullstory/cli-core';
import { Args, Flags } from '@oclif/core';
import {
  computeMetricSpec,
  computeSavedMetric,
  type MetricComputation,
  readSpec,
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
    '<%= config.bin %> analytics metrics compute Hk3mPq8sT2vW',
    '<%= config.bin %> analytics metrics compute Hk3mPq8sT2vW --time-range past_7_days --json',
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
    ...timeRangeFlags(timeRangePresets, { saved: true }),
  };

  async run(): Promise<MetricComputation> {
    const parsed = await this.parse(MetricsCompute);
    const args = textInput(parsed.args);
    const flags = textInput(parsed.flags);
    if (Boolean(args.id) === Boolean(flags.file)) {
      this.error(
        args.id
          ? 'Pass a saved metric ID or --file, not both.'
          : 'Pass a saved metric ID or --file.',
        {
          exit: ExitCode.Usage,
          suggestions: ['See the examples in fullstory analytics metrics compute --help.'],
        },
      );
    }
    // Checks that need no server run before the login, so their errors come first.
    const timeRange = timeRangeFrom(flags);
    const spec = flags.file ? await readSpec(flags.file) : undefined;

    const context = await this.resolveOrgContext(parsed.flags);
    const backends = this.backendsFor(context);
    const computation = spec
      ? await backends.run(computeMetricSpec, spec)
      : await backends.run(computeSavedMetric, {
          id: args.id ?? '',
          ...(timeRange && { timeRange }),
        });

    this.log(renderComputation(computation));
    return computation;
  }
}
