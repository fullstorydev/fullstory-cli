import { ExitCode, formatTable, OrgCommand, readJsonObject } from '@fullstory/cli-core';
import { Flags } from '@oclif/core';
import { listSessions, type SessionList } from '../../capabilities/sessions.ts';

const sources = ['segment', 'file', 'metric'];

export default class SessionsList extends OrgCommand {
  static override summary = 'List sessions that match a segment or a saved metric.';

  static override description =
    'Each row is one user, with one representative session. --file takes a segment filter in the format analytics segments get shows, and saves nothing.';

  static override examples = [
    '<%= config.bin %> sessions list --segment abc123',
    '<%= config.bin %> sessions list --file filter.json',
    '<%= config.bin %> sessions list --metric nQ56hnS3rvT4 --limit 50 --json',
  ];

  static override flags = {
    segment: Flags.string({ description: 'Saved segment ID.', exactlyOne: sources }),
    file: Flags.string({
      char: 'f',
      description: 'Segment filter file. Use - to read it from stdin.',
      exactlyOne: sources,
    }),
    metric: Flags.string({ description: 'Saved metric ID.', exactlyOne: sources }),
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
    if (!flags.segment && !flags.metric && !flags.file) {
      this.error('Pass --segment, --file or --metric.', { exit: ExitCode.Usage });
    }
    const filter = flags.file ? await readJsonObject(flags.file) : undefined;
    const context = await this.resolveOrgContext(flags);
    const list = await this.backendsFor(context).run(listSessions, {
      segment: flags.segment,
      metric: flags.metric,
      filter,
      limit: flags.limit,
      offset: flags.offset,
    });

    this.log(
      formatTable(list.sessions, [
        {
          header: 'User',
          value: session => session.email ?? session.display_name ?? session.user_id,
        },
        // Two users can share an email, so the ID tells them apart and feeds users get.
        { header: 'User ID', value: session => session.user_id },
        {
          header: 'Last event',
          value: session => session.last_event_at?.replace('T', ' ').slice(0, 16),
        },
        { header: 'Events', value: session => session.num_events },
        { header: 'URL', value: session => session.session_url },
      ]),
    );
    if (list.matching_sessions !== undefined) {
      this.log(`${list.sessions.length} shown, ${list.matching_sessions} sessions match.`);
    }
    return list;
  }
}
