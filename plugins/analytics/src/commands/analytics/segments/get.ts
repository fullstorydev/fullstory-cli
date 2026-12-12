import { ExitCode, OrgCommand } from '@fullstory/cli-core';
import { Args } from '@oclif/core';
import { getSegment, type SegmentDetails } from '../../../capabilities/segments.ts';
import { renderSegment } from '../../../render.ts';

export default class SegmentsGet extends OrgCommand {
  static override summary = 'Show a saved segment and its filter.';

  static override description =
    'The filter is in the format create --file and sessions list --file take, so you can change it and save it as a new segment.';

  static override args = {
    id: Args.string({ description: 'Saved segment ID', required: true }),
  };

  async run(): Promise<SegmentDetails> {
    const { args, flags } = await this.parse(SegmentsGet);
    const context = await this.resolveOrgContext(flags);
    const segment = await this.backendsFor(context).run(getSegment, { id: args.id });
    if (!segment) {
      this.error(`No segment ${args.id} in this org.`, {
        exit: ExitCode.Usage,
        suggestions: ['Find one with: fullstory analytics segments list --search <name>'],
      });
    }
    this.log(renderSegment(segment));
    return segment;
  }
}
