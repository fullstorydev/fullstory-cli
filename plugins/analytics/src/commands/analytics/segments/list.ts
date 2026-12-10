import { OrgCommand } from '@fullstory/cli-core';
import { listSegments, type SegmentList } from '../../../capabilities/segments.ts';
import { listFlags } from '../../../flags.ts';
import { renderSegmentList } from '../../../render.ts';

export default class SegmentsList extends OrgCommand {
  static override summary = 'List saved segments.';

  static override flags = listFlags;

  async run(): Promise<SegmentList> {
    const { flags } = await this.parse(SegmentsList);
    const context = await this.resolveOrgContext(flags);
    // The tool needs a filter, so "everything" is a regex that matches every name.
    const list = await this.backendsFor(context).run(listSegments, {
      search: flags.search ?? (flags.mine ? undefined : '.*'),
      mine: flags.mine,
      limit: flags.limit,
      ...(flags.offset !== undefined && { offset: flags.offset }),
    });
    this.log(renderSegmentList(list));
    return list;
  }
}
