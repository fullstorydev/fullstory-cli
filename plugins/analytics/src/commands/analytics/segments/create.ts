import { ExitCode, isPersonAtTerminal, OrgCommand, readJsonObject } from '@fullstory/cli-core';
import { Args, Flags, ux } from '@oclif/core';
import {
  type BuiltSegment,
  buildSegment,
  type CreatedSegment,
  createSegment,
} from '../../../capabilities/segments.ts';
import { timeRangePresets } from '../../../capabilities/shared.ts';
import { timeRangeFlags, timeRangeFrom } from '../../../flags.ts';

export default class SegmentsCreate extends OrgCommand {
  static override summary = 'Save a segment from a filter file, or build one from a description.';

  static override description =
    `With --file, saves the filter as it is: did, user and constraints, in the format segments get shows. Run sessions list --file first to check who it matches.

With a description, Fullstory turns it into a segment and saves it. This can take a minute.`;

  static override examples = [
    '<%= config.bin %> analytics segments create --file filter.json --name "Pricing visitors"',
    '<%= config.bin %> analytics segments create "Users who added to cart but never checked out"',
    '<%= config.bin %> analytics segments create "Users who rage clicked on checkout" --time-range past_7_days',
  ];

  static override args = {
    // stdin holds the filter for --file -, never the description.
    question: Args.string({ description: 'Who to match, in plain words', ignoreStdin: true }),
  };

  static override flags = {
    file: Flags.string({
      char: 'f',
      description: 'Segment filter file. Use - to read it from stdin.',
      exclusive: ['time-range', 'from'],
    }),
    name: Flags.string({ description: 'Name to save the segment under.' }),
    description: Flags.string({ description: 'Description to save with the segment.' }),
    ...timeRangeFlags(
      timeRangePresets,
      'Time range preset, for a description. Fullstory uses the past 30 days when you set none.',
    ),
  };

  async run(): Promise<CreatedSegment | BuiltSegment> {
    const { args, flags } = await this.parse(SegmentsCreate);
    if (Boolean(args.question) === Boolean(flags.file)) {
      this.error('Pass a description or --file, not both.', {
        exit: ExitCode.Usage,
        suggestions: ['See examples: fullstory analytics segments create --help'],
      });
    }
    const range = timeRangeFrom(flags);
    const timeRange = range ? { timeRange: range } : {};
    const context = await this.resolveOrgContext(flags);
    const backends = this.backendsFor(context);
    const naming = {
      ...(flags.name && { name: flags.name }),
      ...(flags.description && { description: flags.description }),
    };

    if (flags.file) {
      const filter = await readJsonObject(flags.file);
      const created = await backends.run(createSegment, { filter, ...naming });
      this.log(`Saved segment ${created.segment_id}`);
      if (created.segment_url) this.log(`Open in Fullstory: ${created.segment_url}`);
      return created;
    }

    const showProgress = isPersonAtTerminal(this.outputMode, this.terminal);
    if (showProgress) ux.action.start('Building the segment', undefined, { stdout: false });
    const built = await backends
      .run(buildSegment, { question: args.question ?? '', ...naming, ...timeRange })
      .finally(() => showProgress && ux.action.stop());

    this.log(`Saved segment ${built.name ?? ''} ${built.segment_id}`.replace(/\s+/g, ' ').trim());
    if (built.segment_url) this.log(`Open in Fullstory: ${built.segment_url}`);
    return built;
  }
}
