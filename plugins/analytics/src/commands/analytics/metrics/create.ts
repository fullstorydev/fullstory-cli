import { isPersonAtTerminal, OrgCommand } from '@fullstory/cli-core';
import { Args, Flags, ux } from '@oclif/core';
import {
  type CreatedMetric,
  createMetric,
  savedMetricTimeRanges,
} from '../../../capabilities/metrics.ts';
import { timeRangeFlags, timeRangeFrom } from '../../../flags.ts';

export default class MetricsCreate extends OrgCommand {
  static override summary = 'Build and save a metric from a question.';

  static override description =
    'Fullstory turns the question into a metric and saves it. This can take a minute.';

  static override examples = [
    '<%= config.bin %> analytics metrics create "How many sessions reached checkout?" --type single_number',
    '<%= config.bin %> analytics metrics create "Top pages by rage clicks" --type top_n --name "Rage pages"',
  ];

  static override args = {
    question: Args.string({ description: 'What to measure, in plain words', required: true }),
  };

  static override flags = {
    type: Flags.string({
      description: 'Shape of the result.',
      options: ['single_number', 'top_n', 'trend'],
      required: true,
    }),
    name: Flags.string({ description: 'Name to save the metric under.' }),
    description: Flags.string({ description: 'Description to save with the metric.' }),
    segment: Flags.string({
      description: 'Segment ID to compare. Repeat for several.',
      multiple: true,
    }),
    ...timeRangeFlags(savedMetricTimeRanges),
  };

  async run(): Promise<CreatedMetric> {
    const { args, flags } = await this.parse(MetricsCreate);
    const context = await this.resolveOrgContext(flags);
    const timeRange = timeRangeFrom(flags);

    const showProgress = isPersonAtTerminal(this.outputMode, this.terminal);
    if (showProgress) ux.action.start('Building the metric', undefined, { stdout: false });
    const created = await this.backendsFor(context)
      .run(createMetric, {
        question: args.question,
        type: flags.type as 'single_number' | 'top_n' | 'trend',
        ...(flags.name && { name: flags.name }),
        ...(flags.description && { description: flags.description }),
        ...(flags.segment && { segments: flags.segment }),
        ...(timeRange && { timeRange }),
      })
      .finally(() => showProgress && ux.action.stop());

    this.log(`Saved metric ${created.name ?? ''} ${created.id}`.replace(/\s+/g, ' ').trim());
    for (const warning of created.warnings) this.warn(warning);
    if (created.url) this.log(`Open in Fullstory: ${created.url}`);
    return created;
  }
}
