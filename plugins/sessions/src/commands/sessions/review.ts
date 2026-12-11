import { isPersonAtTerminal, OrgCommand } from '@fullstory/cli-core';
import { Args, Flags, ux } from '@oclif/core';
import { reviewArguments, reviewSession, type SessionReview } from '../../capabilities/sessions.ts';

export default class SessionsReview extends OrgCommand {
  static override summary =
    'Show a session in brief: the user, the device, and the key events in order.';

  static override description =
    `Give a session or trace URL, a short link, a <device>:<session> ID, or an email. An email or --uid reviews that user's latest session.

It lists what happened. It does not write a summary or point out problems.

Counts as a session review, at the same price as a review from the Fullstory MCP server.`;

  static override examples = [
    '<%= config.bin %> sessions review "https://app.fullstory.com/ui/o-1-na1/session/123:456"',
    '<%= config.bin %> sessions review ana@example.com',
    '<%= config.bin %> sessions review --uid user-4821',
  ];

  static override args = {
    session: Args.string({
      description: 'Session or trace URL, <device>:<session> ID, or email',
    }),
  };

  static override flags = {
    trace: Flags.string({ description: 'Trace ID to review.' }),
    uid: Flags.string({
      description: 'Review the latest session of the user your app identified with this ID.',
    }),
  };

  async run(): Promise<SessionReview> {
    const { args, flags } = await this.parse(SessionsReview);
    const target = { session: args.session, trace: flags.trace, uid: flags.uid };
    // Check the target before anything that counts.
    reviewArguments(target);
    const context = await this.resolveOrgContext(flags);

    const showProgress = isPersonAtTerminal(this.outputMode, this.terminal);
    if (showProgress) ux.action.start('Reviewing the session', undefined, { stdout: false });
    const review = await this.backendsFor(context)
      .run(reviewSession, target)
      .finally(() => showProgress && ux.action.stop());

    this.log(review.summary);
    return review;
  }
}
