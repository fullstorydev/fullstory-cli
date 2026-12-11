import { formatTable, OrgCommand } from '@fullstory/cli-core';
import { Args, Flags } from '@oclif/core';
import { listSessions } from '../../capabilities/sessions.ts';
import {
  getUser,
  matchingUsers,
  onlyUser,
  type User,
  userLookup,
} from '../../capabilities/users.ts';

// Enough rows to show the choices when a lookup matches several users.
const lookupLimit = 10;

export default class UsersGet extends OrgCommand {
  static override summary = 'Show a user and their recent sessions.';

  static override description =
    'Find the user by Fullstory user ID, email, the part of the email before the @, display name or uid. Anything but a user ID makes one more call to find the ID. When more than one user matches, the command lists them so you can pick an ID.';

  static override examples = [
    '<%= config.bin %> users get 5074255921840128',
    '<%= config.bin %> users get ana@example.com',
    '<%= config.bin %> users get ana',
    '<%= config.bin %> users get --name "Ana Lopez"',
    '<%= config.bin %> users get --uid user-4821',
  ];

  static override args = {
    user: Args.string({
      description: 'Fullstory user ID, email, or the part of the email before the @',
    }),
  };

  static override flags = {
    segment: Flags.string({
      description: 'Only sessions in this saved segment.',
      exclusive: ['metric'],
    }),
    metric: Flags.string({
      description: 'Only sessions in this saved metric.',
      exclusive: ['segment'],
    }),
    limit: Flags.integer({ description: 'How many sessions to return.', min: 1, max: 50 }),
    name: Flags.string({ description: 'Display name, exact.' }),
    uid: Flags.string({ description: 'The ID your app passed when it identified the user.' }),
  };

  async run(): Promise<User> {
    const { args, flags } = await this.parse(UsersGet);
    // Check the input before any call.
    const lookup = userLookup({ user: args.user, name: flags.name, uid: flags.uid });
    const context = await this.resolveOrgContext(flags);
    const backends = this.backendsFor(context);
    const id =
      'id' in lookup
        ? lookup.id
        : onlyUser(
            matchingUsers(
              await backends.run(listSessions, { filter: lookup.filter, limit: lookupLimit }),
            ),
            lookup.label,
          );
    const user = await backends.run(getUser, {
      id,
      segment: flags.segment,
      metric: flags.metric,
      limit: flags.limit,
    });

    this.log(
      `${user.display_name ?? user.email ?? user.user_id}${user.email ? ` <${user.email}>` : ''}`,
    );
    if (user.total_sessions !== undefined) this.log(`${user.total_sessions} sessions`);
    this.log(
      formatTable(user.sessions, [
        {
          header: 'Last event',
          value: session => session.last_event_at?.replace('T', ' ').slice(0, 16),
        },
        { header: 'Events', value: session => session.num_events },
        { header: 'URL', value: session => session.session_url },
      ]),
    );
    return user;
  }
}
