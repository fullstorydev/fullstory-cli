import { OrgCommand, textInput, withProgress } from '@fullstory/cli-core';
import { Args, Flags } from '@oclif/core';
import {
  checkSessionOrg,
  reviewArguments,
  reviewSession,
  type SessionReview,
} from '../../capabilities/sessions.ts';

export default class SessionsReview extends OrgCommand {
  static override summary =
    'Show a session in brief: the user, the device, and the key events in order.';

  static override description =
    `Give a session or trace URL, a short link, a <device>:<session> ID, or an email. An email or --uid reviews that user's latest session.

It lists what happened. It does not write a summary or point out problems.`;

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
    const parsed = await this.parse(SessionsReview);
    const args = textInput(parsed.args);
    const flags = textInput(parsed.flags);
    const target = { session: args.session, trace: flags.trace, uid: flags.uid };
    // Check the target before any call.
    reviewArguments(target);
    const context = await this.resolveOrgContext(parsed.flags);
    checkSessionOrg(args.session, context.org);

    const review = await withProgress(this.outputMode, this.terminal, 'Reviewing the session', () =>
      this.backendsFor(context).run(reviewSession, target),
    );

    this.log(review.summary);
    return review;
  }
}
