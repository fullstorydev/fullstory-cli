import { ExitCode, OrgCommand, readJsonObject } from '@fullstory/cli-core';
import { Args, Flags } from '@oclif/core';
import {
  type BuiltSegment,
  buildSegment,
  type CreatedSegment,
  createSegment,
} from '../../../capabilities/segments.ts';
import { textInput } from '../../../flags.ts';
import { withProgress } from '../../../progress.ts';
import { link, savedLine } from '../../../render.ts';

export default class SegmentsCreate extends OrgCommand {
  static override summary = 'Save a segment from a filter file, or build one from a description.';

  static override description =
    `With --file, saves the filter as it is: did, user and constraints, in the format segments get shows.

With a description, Fullstory turns it into a segment and saves it. This can take a minute.`;

  static override examples = [
    '<%= config.bin %> analytics segments create --file filter.json --name "Pricing visitors"',
    '<%= config.bin %> analytics segments create "Users who added to cart but never checked out"',
  ];

  static override args = {
    // stdin holds the filter for --file -, never the description.
    description: Args.string({ description: 'Who to match, in plain words', ignoreStdin: true }),
  };

  static override flags = {
    file: Flags.string({
      char: 'f',
      description: 'Segment filter file. Use - to read it from stdin.',
    }),
    name: Flags.string({ description: 'Name to save the segment under.' }),
    description: Flags.string({ description: 'Description to save with the segment.' }),
  };

  async run(): Promise<CreatedSegment | BuiltSegment> {
    const parsed = await this.parse(SegmentsCreate);
    const args = textInput(parsed.args);
    const flags = textInput(parsed.flags);
    if (Boolean(args.description) === Boolean(flags.file)) {
      this.error(
        args.description
          ? 'Pass a description or --file, not both.'
          : 'Pass a description or --file.',
        {
          exit: ExitCode.Usage,
          suggestions: ['See the examples in fullstory analytics segments create --help.'],
        },
      );
    }
    // Reading the file needs no server, so its errors come before the login's.
    const filter = flags.file ? await readJsonObject(flags.file) : undefined;

    const context = await this.resolveOrgContext(parsed.flags);
    const backends = this.backendsFor(context);
    const naming = {
      ...(flags.name && { name: flags.name }),
      ...(flags.description && { description: flags.description }),
    };

    if (filter) {
      const created = await backends.run(createSegment, { filter, ...naming });
      this.log(savedLine('segment', flags.name, created.segment_id));
      if (created.segment_url) this.log(link(created.segment_url));
      return created;
    }

    const built = await withProgress(this.outputMode, this.terminal, 'Building the segment', () =>
      backends.run(buildSegment, { question: args.description ?? '', ...naming }),
    );

    this.log(savedLine('segment', built.name, built.segment_id));
    if (built.segment_url) this.log(link(built.segment_url));
    return built;
  }
}
