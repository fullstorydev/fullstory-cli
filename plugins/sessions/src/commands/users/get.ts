import { formatTable, OrgCommand } from '@fullstory/cli-core';
import { Args, Flags } from '@oclif/core';
import { getUser, type User } from '../../capabilities/users.ts';

export default class UsersGet extends OrgCommand {
  static override summary = 'Show a user and their recent sessions.';

  static override args = {
    id: Args.string({ description: 'Fullstory user ID', required: true }),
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
  };

  async run(): Promise<User> {
    const { args, flags } = await this.parse(UsersGet);
    const context = await this.resolveOrgContext(flags);
    const user = await this.backendsFor(context).run(getUser, {
      id: args.id,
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
