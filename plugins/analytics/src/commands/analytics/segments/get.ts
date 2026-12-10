import { ExitCode, OrgCommand } from '@fullstory/cli-core';
import { Args } from '@oclif/core';
import { getSegment, type SegmentDetails } from '../../../capabilities/segments.ts';
import { textInput } from '../../../flags.ts';
import { renderSegment } from '../../../render.ts';

export default class SegmentsGet extends OrgCommand {
  static override summary = 'Show a saved segment and its filter.';

  static override description =
    'The filter is in the format create --file and sessions list --file take, so you can change it and save it as a new segment.';

  static override examples = [
    '<%= config.bin %> analytics segments get Rt7nWx2kLp4Q',
    '<%= config.bin %> analytics segments get Rt7nWx2kLp4Q --json | jq .filter > filter.json',
  ];

  static override args = {
    id: Args.string({ description: 'Saved segment ID', required: true }),
  };

  async run(): Promise<SegmentDetails> {
    const { args, flags } = await this.parse(SegmentsGet);
    const { id } = textInput(args);
    if (!id) {
      this.error('Pass a saved segment ID.', {
        exit: ExitCode.Usage,
        suggestions: ['Find one with fullstory analytics segments list --search <name>.'],
      });
    }
    const context = await this.resolveOrgContext(flags);
    const segment = await this.backendsFor(context).run(getSegment, { id });
    this.log(renderSegment(segment));
    return segment;
  }
}
