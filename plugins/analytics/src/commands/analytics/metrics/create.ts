import { ExitCode, OrgCommand } from '@fullstory/cli-core';
import { Args, Flags } from '@oclif/core';
import {
  type BuiltMetric,
  buildMetric,
  type CreatedMetric,
  createMetric,
  readSpec,
} from '../../../capabilities/metrics.ts';
import { timeRangePresets } from '../../../capabilities/shared.ts';
import { textInput, timeRangeFlags, timeRangeFrom } from '../../../flags.ts';
import { withProgress } from '../../../progress.ts';
import { link, savedLine } from '../../../render.ts';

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
    ...timeRangeFlags(timeRangePresets, { scope: ', for a question' }),
  };

  async run(): Promise<CreatedMetric | BuiltMetric> {
    const parsed = await this.parse(MetricsCreate);
    const args = textInput(parsed.args);
    const flags = textInput(parsed.flags);
    if (Boolean(args.question) === Boolean(flags.file)) {
      this.error(
        args.question ? 'Pass a question or --file, not both.' : 'Pass a question or --file.',
        {
          exit: ExitCode.Usage,
          suggestions: ['See the examples in fullstory analytics metrics create --help.'],
        },
      );
    }
    if (!flags.file && !flags.type) {
      this.error('A question needs --type.', {
        exit: ExitCode.Usage,
        suggestions: ['Add --type single_number, --type top_n or --type trend.'],
      });
    }
    // Checks that need no server run before the login, so their errors come first.
    const timeRange = timeRangeFrom(flags);
    const spec = flags.file ? await readSpec(flags.file) : undefined;

    const context = await this.resolveOrgContext(parsed.flags);
    const backends = this.backendsFor(context);
    const naming = {
      ...(flags.name && { name: flags.name }),
      ...(flags.description && { description: flags.description }),
    };

    if (spec) {
      const created = await backends.run(createMetric, { spec, ...naming });
      this.log(savedLine('metric', flags.name, created.metric_id));
      if (created.metric_url) this.log(link(created.metric_url));
      return created;
    }

    const built = await withProgress(this.outputMode, this.terminal, 'Building the metric', () =>
      backends.run(buildMetric, {
        question: args.question ?? '',
        type: flags.type as 'single_number' | 'top_n' | 'trend',
        ...naming,
        ...(flags.segment && { segments: flags.segment }),
        ...(timeRange && { timeRange }),
      }),
    );

    this.log(savedLine('metric', built.name, built.metric_id));
    for (const warning of built.warnings) this.warn(warning);
    if (built.metric_url) this.log(link(built.metric_url));
    return built;
  }
}
