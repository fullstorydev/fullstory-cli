import {
  ExitCode,
  formatTable,
  OrgCommand,
  plural,
  readJsonObject,
  textInput,
} from '@fullstory/cli-core';
import { Flags } from '@oclif/core';
import { listSessions, type SessionList } from '../../capabilities/sessions.ts';

const sources = ['segment', 'file', 'metric'];

export default class SessionsList extends OrgCommand {
  static override summary = 'List sessions that match a segment or a saved metric.';

  static override description =
    'Each row is one user, with one representative session. --all-sessions shows every matching session of those users instead. --file takes a segment filter in the format analytics segments get shows, and saves nothing.';

  static override examples = [
    '<%= config.bin %> sessions list --segment abc123',
    '<%= config.bin %> sessions list --file filter.json',
    '<%= config.bin %> sessions list --metric Hk3mPq8sT2vW --limit 50 --json',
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
    'all-sessions': Flags.boolean({
      description:
        'Every matching session of each user, not one each. --limit still counts users. Not with --file.',
      exclusive: ['file'],
    }),
  };

  async run(): Promise<SessionList> {
    const parsed = await this.parse(SessionsList);
    const flags = textInput(parsed.flags);
    if (!flags.segment && !flags.metric && !flags.file) {
      this.error('Pass --segment, --file or --metric.', { exit: ExitCode.Usage });
    }
    const filter = flags.file ? await readJsonObject(flags.file) : undefined;
    const context = await this.resolveOrgContext(parsed.flags);
    const list = await this.backendsFor(context).run(listSessions, {
      segment: flags.segment,
      metric: flags.metric,
      filter,
      limit: flags.limit,
      offset: flags.offset,
      allSessions: flags['all-sessions'],
    });

    if (list.sessions.length === 0) {
      this.log('No sessions.');
      return list;
    }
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
      const users = new Set(list.sessions.map(session => session.user_id)).size;
      const shown = flags['all-sessions']
        ? `${plural(list.sessions.length, 'session')} of ${plural(users, 'user')} shown`
        : `${list.sessions.length} shown`;
      const match = list.matching_sessions === 1 ? 'matches' : 'match';
      this.log(`${shown}, ${plural(list.matching_sessions, 'session')} ${match}.`);
    }
    return list;
  }
}
