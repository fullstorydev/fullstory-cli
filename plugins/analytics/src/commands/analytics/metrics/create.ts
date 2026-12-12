import { ExitCode, isPersonAtTerminal, OrgCommand, readJsonObject } from '@fullstory/cli-core';
import { Args, Flags, ux } from '@oclif/core';
import {
  type BuiltMetric,
  buildMetric,
  type CreatedMetric,
  createMetric,
  type MetricSpec,
} from '../../../capabilities/metrics.ts';
import { timeRangePresets } from '../../../capabilities/shared.ts';
import { timeRangeFlags, timeRangeFrom } from '../../../flags.ts';

export default class MetricsCreate extends OrgCommand {
  static override summary = 'Save a metric from a spec file, or build one from a question.';

  static override description =
    `With --file, saves the spec as it is, in the format compute --file takes. Run compute --file first to check the numbers.

With a question, Fullstory turns it into a metric and saves it. This can take a minute.`;

  static override examples = [
    '<%= config.bin %> analytics metrics create --file spec.json --name "Dead click sessions"',
    '<%= config.bin %> analytics metrics create "How many sessions reached checkout?" --type single_number',
    '<%= config.bin %> analytics metrics create "Top pages by rage clicks" --type top_n --name "Rage pages"',
  ];

  static override args = {
    // stdin holds the spec for --file -, never the question.
    question: Args.string({ description: 'What to measure, in plain words', ignoreStdin: true }),
  };

  static override flags = {
    file: Flags.string({
      char: 'f',
      description: 'Metric spec file. Use - to read it from stdin.',
      exclusive: ['type', 'segment', 'time-range', 'from'],
    }),
    type: Flags.string({
      description: 'Shape of the result, for a question.',
      options: ['single_number', 'top_n', 'trend'],
    }),
    name: Flags.string({ description: 'Name to save the metric under.' }),
    description: Flags.string({ description: 'Description to save with the metric.' }),
    segment: Flags.string({
      description: 'Segment ID to compare, for a question. Repeat for several.',
      multiple: true,
    }),
    ...timeRangeFlags(timeRangePresets),
  };

  async run(): Promise<CreatedMetric | BuiltMetric> {
    const { args, flags } = await this.parse(MetricsCreate);
    if (Boolean(args.question) === Boolean(flags.file)) {
      this.error('Pass a question or --file, not both.', {
        exit: ExitCode.Usage,
        suggestions: ['See examples: fullstory analytics metrics create --help'],
      });
    }
    const context = await this.resolveOrgContext(flags);
    const backends = this.backendsFor(context);
    const naming = {
      ...(flags.name && { name: flags.name }),
      ...(flags.description && { description: flags.description }),
    };

    if (flags.file) {
      const spec = (await readJsonObject(flags.file)) as MetricSpec;
      const created = await backends.run(createMetric, { spec, ...naming });
      this.log(`Saved metric ${created.metric_id}`);
      if (created.metric_url) this.log(`Open in Fullstory: ${created.metric_url}`);
      return created;
    }

    if (!flags.type) {
      this.error('A question needs --type.', {
        exit: ExitCode.Usage,
        suggestions: ['Add --type single_number, --type top_n or --type trend.'],
      });
    }
    const timeRange = timeRangeFrom(flags);
    const showProgress = isPersonAtTerminal(this.outputMode, this.terminal);
    if (showProgress) ux.action.start('Building the metric', undefined, { stdout: false });
    const built = await backends
      .run(buildMetric, {
        question: args.question ?? '',
        type: flags.type as 'single_number' | 'top_n' | 'trend',
        ...naming,
        ...(flags.segment && { segments: flags.segment }),
        ...(timeRange && { timeRange }),
      })
      .finally(() => showProgress && ux.action.stop());

    this.log(`Saved metric ${built.name ?? ''} ${built.metric_id}`.replace(/\s+/g, ' ').trim());
    for (const warning of built.warnings) this.warn(warning);
    if (built.metric_url) this.log(`Open in Fullstory: ${built.metric_url}`);
    return built;
  }
}
