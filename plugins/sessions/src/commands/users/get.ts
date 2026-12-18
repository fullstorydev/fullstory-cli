import { formatTable, OrgCommand, plural, printable, textInput } from '@fullstory/cli-core';
import { Args, Flags } from '@oclif/core';
import { findUsers, getUser, onlyUser, type User, userLookup } from '../../capabilities/users.ts';

// Enough rows to show the choices when a lookup matches several users.
const lookupLimit = 10;

export default class UsersGet extends OrgCommand {
  static override summary = 'Show a user and their recent sessions.';

  static override description =
    'Find the user by Fullstory user ID, email, the part of the email before the @, display name or uid. Anything but a user ID makes one more call to find the ID. When more than one user matches, the command lists them so you can pick an ID.';

  static override examples = [
    '<%= config.bin %> users get 4815162342108642',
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
    limit: Flags.integer({
      description:
        "How many sessions to return, up to 50. Fullstory returns 10 when you don't set it.",
      min: 1,
      max: 50,
    }),
    name: Flags.string({ description: 'Display name, exact.' }),
    uid: Flags.string({ description: 'The ID your app passed when it identified the user.' }),
  };

  async run(): Promise<User> {
    const parsed = await this.parse(UsersGet);
    const args = textInput(parsed.args);
    const flags = textInput(parsed.flags);
    // Check the input before any call.
    const lookup = userLookup({ user: args.user, name: flags.name, uid: flags.uid });
    const context = await this.resolveOrgContext(parsed.flags);
    const backends = this.backendsFor(context);
    const id =
      'id' in lookup
        ? lookup.id
        : onlyUser(
            await backends.run(findUsers, { filter: lookup.filter, limit: lookupLimit }),
            lookup.label,
          );
    const user = await backends.run(getUser, {
      id,
      segment: flags.segment,
      metric: flags.metric,
      limit: flags.limit,
    });

    this.log(printable(userLine(user)));
    if (user.total_sessions !== undefined) this.log(plural(user.total_sessions, 'session'));
    if (user.sessions.length === 0) {
      // "0 sessions" above already says so. The count is all time, so name the filter.
      const within = flags.segment ? ' in this segment' : flags.metric ? ' in this metric' : '';
      if (user.total_sessions !== 0) this.log(`No sessions${within}.`);
      return user;
    }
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

/** The display name and email, or whichever the user has, or the ID. */
function userLine(user: User): string {
  if (user.display_name && user.email) return `${user.display_name} <${user.email}>`;
  return user.display_name ?? user.email ?? user.user_id;
}
