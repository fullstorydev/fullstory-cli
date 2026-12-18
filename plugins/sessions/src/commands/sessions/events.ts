import { ExitCode, FullstoryError, OrgCommand, textInput, textOf } from '@fullstory/cli-core';
import { Args, Flags } from '@oclif/core';
import {
  checkEventWindow,
  checkSessionOrg,
  checkSessionReference,
  getSessionEvents,
  type SessionEvents,
} from '../../capabilities/sessions.ts';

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
      description:
        'Only events at or after this time: RFC 3339, or YYYY-MM-DD or YYYY-MM-DDTHH:MM in UTC. Needs --to.',
      dependsOn: ['to'],
    }),
    to: Flags.string({
      description:
        'Only events at or before this time, in the same formats as --from. Needs --from.',
      dependsOn: ['from'],
    }),
  };

  async run(): Promise<SessionEvents> {
    const parsed = await this.parse(SessionsEvents);
    const args = textInput(parsed.args);
    const flags = textInput(parsed.flags);
    // Check the input before any call. oclif counts blank input as given; fail with its words.
    if (!args.session) {
      throw usage(
        `Missing 1 required arg:\nsession  ${SessionsEvents.args.session.description}\nSee more help with --help`,
      );
    }
    checkSessionReference(args.session);
    if (Boolean(flags.from) !== Boolean(flags.to)) {
      const [given, missing] = flags.from ? ['from', 'to'] : ['to', 'from'];
      throw usage(
        `The following error occurred:\n  All of the following must be provided when using --${given}: --${missing}\nSee more help with --help`,
      );
    }
    if (flags.from && flags.to) checkEventWindow(flags.from, flags.to);

    const context = await this.resolveOrgContext(parsed.flags);
    checkSessionOrg(args.session, context.org);
    const result = await this.backendsFor(context).run(getSessionEvents, {
      session: args.session,
      from: flags.from,
      to: flags.to,
    });
    this.log(textOf(result.events) === undefined ? 'No events.' : result.events);
    return result;
  }
}

function usage(message: string): FullstoryError {
  return new FullstoryError(message, { exitCode: ExitCode.Usage });
}
