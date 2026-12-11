import { OrgCommand } from '@fullstory/cli-core';
import { Args, Flags } from '@oclif/core';
import { getSessionEvents, type SessionEvents } from '../../capabilities/sessions.ts';

export default class SessionsEvents extends OrgCommand {
  static override summary = 'Show what happened in a session, event by event.';

  static override description =
    'Times are minutes:seconds from the start of the session. (+Ns) is the time since the event before.';

  static override examples = [
    '<%= config.bin %> sessions events "https://app.fullstory.com/ui/o-1-na1/session/123:456"',
  ];

  static override args = {
    session: Args.string({
      description: 'Session URL or <device>:<session> ID',
      required: true,
    }),
  };

  static override flags = {
    from: Flags.string({
      description: 'Only events after this time, as RFC 3339. Needs --to.',
      dependsOn: ['to'],
    }),
    to: Flags.string({
      description: 'Only events before this time, as RFC 3339. Needs --from.',
      dependsOn: ['from'],
    }),
  };

  async run(): Promise<SessionEvents> {
    const { args, flags } = await this.parse(SessionsEvents);
    const context = await this.resolveOrgContext(flags);
    const result = await this.backendsFor(context).run(getSessionEvents, {
      session: args.session,
      from: flags.from,
      to: flags.to,
    });
    this.log(result.events);
    return result;
  }
}
