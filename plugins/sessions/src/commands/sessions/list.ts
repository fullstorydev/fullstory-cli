import { ExitCode, formatTable, OrgCommand } from '@fullstory/cli-core';
import { Flags } from '@oclif/core';
import { listSessions, type SessionList } from '../../capabilities/sessions.ts';

export default class SessionsList extends OrgCommand {
  static override summary = 'List sessions that match a saved segment or metric.';

  static override examples = [
    '<%= config.bin %> sessions list --segment abc123',
    '<%= config.bin %> sessions list --metric nQ56hnS3rvT4 --limit 50 --json',
  ];

  static override flags = {
    segment: Flags.string({ description: 'Saved segment ID.', exactlyOne: ['segment', 'metric'] }),
    metric: Flags.string({ description: 'Saved metric ID.', exactlyOne: ['segment', 'metric'] }),
    limit: Flags.integer({
      description: 'How many to return, up to 50.',
      min: 1,
      max: 50,
      default: 10,
    }),
    offset: Flags.integer({ description: 'How many matches to skip.', min: 0 }),
  };

  async run(): Promise<SessionList> {
    const { flags } = await this.parse(SessionsList);
    if (!flags.segment && !flags.metric) {
      this.error('Pass --segment or --metric.', { exit: ExitCode.Usage });
    }
    const context = await this.resolveOrgContext(flags);
    const list = await this.backendsFor(context).run(listSessions, {
      segment: flags.segment,
      metric: flags.metric,
      limit: flags.limit,
      offset: flags.offset,
    });

    this.log(
      formatTable(list.sessions, [
        {
          header: 'User',
          value: session => session.email ?? session.display_name ?? session.user_id,
        },
        {
          header: 'Last event',
          value: session => session.last_event_at?.replace('T', ' ').slice(0, 16),
        },
        { header: 'Events', value: session => session.events },
        { header: 'URL', value: session => session.url },
      ]),
    );
    if (list.matching_sessions !== undefined) {
      this.log(`${list.sessions.length} shown, ${list.matching_sessions} sessions match.`);
    }
    return list;
  }
}
