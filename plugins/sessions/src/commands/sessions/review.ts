import { isPersonAtTerminal, OrgCommand } from '@fullstory/cli-core';
import { Args, ux } from '@oclif/core';
import { reviewSession, reviewTarget, type SessionReview } from '../../capabilities/sessions.ts';

export default class SessionsReview extends OrgCommand {
  static override summary = 'Summarize what the person did in a session and where they struggled.';

  static override description =
    'Counts as a session review, at the same price as a review from the Fullstory MCP server.';

  static override examples = [
    '<%= config.bin %> sessions review "https://app.fullstory.com/ui/o-1-na1/session/123:456"',
  ];

  static override args = {
    session: Args.string({ description: 'Session URL or <device>:<session> ID', required: true }),
  };

  async run(): Promise<SessionReview> {
    const { args, flags } = await this.parse(SessionsReview);
    // Check the session before anything that counts.
    reviewTarget(args.session);
    const context = await this.resolveOrgContext(flags);

    const showProgress = isPersonAtTerminal(this.outputMode, this.terminal);
    if (showProgress) ux.action.start('Reviewing the session', undefined, { stdout: false });
    const review = await this.backendsFor(context)
      .run(reviewSession, { session: args.session })
      .finally(() => showProgress && ux.action.stop());

    this.log(review.summary);
    return review;
  }
}
