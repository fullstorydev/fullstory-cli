import { OrgCommand, textInput } from '@fullstory/cli-core';
import { listMetrics, type MetricList } from '../../../capabilities/metrics.ts';
import { listFlags } from '../../../flags.ts';
import { renderMetricList } from '../../../render.ts';

export default class MetricsList extends OrgCommand {
  static override summary = 'List saved metrics.';

  static override examples = [
    '<%= config.bin %> analytics metrics list --mine',
    '<%= config.bin %> analytics metrics list --search checkout --limit 25',
  ];

  static override flags = listFlags;

  async run(): Promise<MetricList> {
    const parsed = await this.parse(MetricsList);
    const flags = textInput(parsed.flags);
    const context = await this.resolveOrgContext(parsed.flags);
    // The tool needs a filter, so "everything" is a regex that matches every name.
    const list = await this.backendsFor(context).run(listMetrics, {
      search: flags.search ?? (flags.mine ? undefined : '.*'),
      mine: flags.mine,
      limit: flags.limit,
      ...(flags.offset !== undefined && { offset: flags.offset }),
    });
    this.log(renderMetricList(list));
    return list;
  }
}
