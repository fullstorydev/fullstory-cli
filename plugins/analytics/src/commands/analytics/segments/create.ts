import { isPersonAtTerminal, OrgCommand } from '@fullstory/cli-core';
import { Args, Flags, ux } from '@oclif/core';
import { type CreatedSegment, createSegment } from '../../../capabilities/segments.ts';

export default class SegmentsCreate extends OrgCommand {
  static override summary = 'Build and save a segment from a description of who to match.';

  static override description =
    'Fullstory turns the description into a segment and saves it. This can take a minute.';

  static override examples = [
    '<%= config.bin %> analytics segments create "Users who added to cart but never checked out"',
  ];

  static override args = {
    question: Args.string({ description: 'Who to match, in plain words', required: true }),
  };

  static override flags = {
    name: Flags.string({ description: 'Name to save the segment under.' }),
    description: Flags.string({ description: 'Description to save with the segment.' }),
  };

  async run(): Promise<CreatedSegment> {
    const { args, flags } = await this.parse(SegmentsCreate);
    const context = await this.resolveOrgContext(flags);

    const showProgress = isPersonAtTerminal(this.outputMode, this.terminal);
    if (showProgress) ux.action.start('Building the segment', undefined, { stdout: false });
    const created = await this.backendsFor(context)
      .run(createSegment, {
        question: args.question,
        ...(flags.name && { name: flags.name }),
        ...(flags.description && { description: flags.description }),
      })
      .finally(() => showProgress && ux.action.stop());

    this.log(`Saved segment ${created.name ?? ''} ${created.id}`.replace(/\s+/g, ' ').trim());
    if (created.url) this.log(`Open in Fullstory: ${created.url}`);
    return created;
  }
}
