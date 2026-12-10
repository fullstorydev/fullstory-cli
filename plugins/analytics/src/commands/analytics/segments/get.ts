import { ExitCode, OrgCommand } from '@fullstory/cli-core';
import { Args } from '@oclif/core';
import { listSegments, type SegmentSummary } from '../../../capabilities/segments.ts';

export default class SegmentsGet extends OrgCommand {
  static override summary = 'Show a saved segment.';

  static override args = {
    id: Args.string({ description: 'Saved segment ID', required: true }),
  };

  async run(): Promise<SegmentSummary> {
    const { args, flags } = await this.parse(SegmentsGet);
    const context = await this.resolveOrgContext(flags);
    const { segments } = await this.backendsFor(context).run(listSegments, { id: args.id });
    const segment = segments[0];
    if (!segment) {
      this.error(`No segment ${args.id} in this org.`, {
        exit: ExitCode.Usage,
        suggestions: ['Find one with: fullstory analytics segments list --search <name>'],
      });
    }
    this.log(`${segment.name ?? '(unnamed)'}  ${segment.id}`);
    if (segment.description) this.log(segment.description);
    if (segment.url) this.log(`Open in Fullstory: ${segment.url}`);
    return segment;
  }
}
