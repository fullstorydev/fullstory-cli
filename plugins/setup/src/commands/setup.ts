import path from 'node:path';
import * as prompts from '@clack/prompts';
import {
  apiUrlFor,
  ExitCode,
  FullstoryError,
  isPersonAtTerminal,
  loadLogin,
  OrgCommand,
  type OrgContext,
  RestClient,
  send,
} from '@fullstory/cli-core';
import { Args, Flags, type Interfaces } from '@oclif/core';
import colors from 'picocolors';
import { AGENTS, MANUAL_CHOICE } from '../wizard/agents/index.ts';
import { hostsFor } from '../wizard/hosts.ts';
import { CancelledError, type SetupAccount, type SetupOptions } from '../wizard/options.ts';
import { runSetup, type SetupResult, showIntro } from '../wizard/run.ts';
import { fetchCaptureSnippet } from '../wizard/snippet.ts';
import { Telemetry, telemetryOptOut } from '../wizard/telemetry.ts';

export default class Setup extends OrgCommand {
  static override summary = 'Set up session capture in a project with your own coding agent.';

  static override description =
    `Logs you in, fetches your org's capture snippet, and hands the install to a coding agent you already use: Claude Code, Codex CLI or Gemini CLI run it in this terminal; Cursor, Windsurf, VS Code, Zed and Claude Desktop open with the prompt ready to paste. You read the prompt before anything runs. After the install it adds Subtext review tools to the agent, waits for your first captured session, and offers an optional second step: identify users, link analytics tools and mask sensitive data.

Anonymous install telemetry (step progress, outcomes, timings and agent token use, never your code or data) is on by default. --no-telemetry, DO_NOT_TRACK=1, DISABLE_TELEMETRY=1 or FULLSTORY_TELEMETRY=0 turns it off.`;

  static override examples = [
    '<%= config.bin %> setup',
    '<%= config.bin %> setup ./web --agent claude-code',
    '<%= config.bin %> setup --yes --agent codex --integrations posthog,sentry',
  ];

  static override args = {
    dir: Args.string({
      description: 'App directory to set up. Defaults to the current directory.',
      ignoreStdin: true,
    }),
  };

  static override flags = {
    agent: Flags.string({
      description: 'Coding agent to use, instead of picking one.',
      options: [...AGENTS.map(agent => agent.id), MANUAL_CHOICE],
    }),
    integrations: Flags.string({
      description:
        'Comma-separated analytics tools to link, instead of picking them (posthog, amplitude, mixpanel, statsig, sentry, logrocket, datadog, launchdarkly, growthbook, intercom, pendo, appcues, userpilot, sprig, segment). Other names are passed on as is.',
    }),
    yes: Flags.boolean({
      char: 'y',
      description:
        'Accept every step without asking. The agent runs on its own in the directory, with edits and, depending on the agent, some commands auto-approved. Only use it in a directory you trust.',
    }),
    'print-prompt': Flags.boolean({
      description: 'Print each install prompt as it is built, without running the agent.',
    }),
    mock: Flags.boolean({
      description: 'Try the flow with no network calls: a placeholder org and snippet.',
    }),
    telemetry: Flags.boolean({
      description: 'Send anonymous install telemetry.',
      allowNo: true,
      default: true,
    }),
    debug: Flags.boolean({
      description: 'Print telemetry events and raw agent output on stderr.',
    }),
  };

  async run(): Promise<SetupResult> {
    const { args, flags } = await this.parse(Setup);
    const dir = path.resolve(args.dir ?? process.cwd());
    const personAtTerminal = isPersonAtTerminal(this.outputMode, this.terminal);

    // The agent runs with edits auto-approved, so running without a person needs explicit consent.
    if (!personAtTerminal && !flags.yes) {
      this.error('Setup needs --yes when nobody is at the terminal.', {
        exit: ExitCode.Usage,
        suggestions: [`Pass --yes and --agent <id> to run without prompts in ${dir}.`],
      });
    }
    if (!personAtTerminal && !flags.agent) {
      this.error('Pick a coding agent with --agent when nobody is at the terminal.', {
        exit: ExitCode.Usage,
        suggestions: [
          `Use one of ${[...AGENTS.map(agent => agent.id), MANUAL_CHOICE].join(', ')}.`,
        ],
      });
    }

    const options: SetupOptions = {
      dir,
      mock: flags.mock,
      telemetry: flags.telemetry && !telemetryOptOut(process.env),
      agent: flags.agent,
      integrations: flags.integrations
        ?.split(',')
        .map(name => name.trim())
        .filter(Boolean),
      printPrompt: flags['print-prompt'],
      yes: flags.yes,
      openInBrowser: true,
      debug: flags.debug,
      version: this.config.version,
    };

    // JSON output must be the only thing on stdout, so the screens go to stderr.
    const restoreStdout = this.jsonEnabled() ? sendStdoutToStderr() : undefined;
    try {
      return await this.setUp(options, flags, personAtTerminal);
    } catch (error) {
      if (!(error instanceof CancelledError)) throw error;
      prompts.cancel('Setup canceled. Nothing was changed.');
      throw new FullstoryError('Setup canceled.', { exitCode: ExitCode.Interrupted });
    } finally {
      restoreStdout?.();
    }
  }

  private async setUp(
    options: SetupOptions,
    flags: Interfaces.InferredFlags<typeof OrgCommand.baseFlags>,
    personAtTerminal: boolean,
  ): Promise<SetupResult> {
    const telemetry = new Telemetry(options.telemetry, options.debug);
    if (personAtTerminal) await showIntro(options);
    telemetry.note('wizard_started', {
      mock: options.mock,
      dir_provided: options.dir !== process.cwd(),
    });

    const account = await this.account(options, flags, personAtTerminal);
    telemetry.note('auth_completed', { via: flags['api-key'] ? 'api_key' : 'login' });

    const snippet = await fetchCaptureSnippet(account, {
      mock: options.mock,
      fetch: globalThis.fetch,
    });
    telemetry.note('snippet_fetched');

    // --print-prompt never installs, so it sends nothing and shows no notice.
    if (options.telemetry && !options.printPrompt) {
      prompts.log.info(
        `Anonymous install telemetry is on: step progress and timings, never your code or data. Opt out with ${colors.cyan('--no-telemetry')}.`,
      );
    }
    // The endpoint needs a credential, so delivery starts only now. No step events come before.
    if (options.telemetry && !options.mock && !options.printPrompt) {
      telemetry.authorize(async payload => {
        await send(globalThis.fetch, account.hosts.telemetry, {
          method: 'POST',
          headers: { ...(await account.requestHeaders()), 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          timeoutMs: 3_000,
        });
      });
    }

    return runSetup(options, account, snippet, telemetry);
  }

  /** The org to install into. Logs in first when a person is here and nobody is logged in. */
  private async account(
    options: SetupOptions,
    flags: Interfaces.InferredFlags<typeof OrgCommand.baseFlags>,
    personAtTerminal: boolean,
  ): Promise<SetupAccount> {
    if (options.mock) {
      return {
        orgId: 'o-1G1-na1',
        email: 'demo@example.com',
        region: 'na1',
        hosts: hostsFor(apiUrlFor('na1')),
        requestHeaders: async () => ({ 'User-Agent': this.userAgent }),
      };
    }

    const loggedIn = Boolean(await loadLogin(this.config.configDir).catch(() => undefined));
    if (!flags['api-key'] && !loggedIn && personAtTerminal) await this.logIn(options);

    const context = await this.resolveOrgContext(flags);
    const credential = context.credential;
    const me = context.org ? undefined : await this.whoAmI(context);
    const orgId = context.org ?? me?.orgId;
    if (!orgId) {
      throw new FullstoryError("Fullstory didn't say which org the API key belongs to.", {
        exitCode: ExitCode.Unexpected,
      });
    }
    return {
      orgId,
      email: credential.kind === 'login' ? credential.email : me?.email,
      region: context.region,
      hosts: hostsFor(context.apiUrl),
      requestHeaders: () => context.requestHeaders(),
    };
  }

  /** Runs `fullstory login` inline, with the wizard's sign-up guidance and a longer wait. */
  private async logIn(options: SetupOptions): Promise<void> {
    prompts.log.step('Log in to link this install to your org.');
    prompts.log.info(
      'No account yet? Sign up in the browser. If you just created one, finish the email verification and password steps there: this window picks the login back up.',
    );
    // Asked before a browser tab pops open. The answer covers every page setup opens.
    const consent = await prompts.confirm({ message: 'Launch browser automatically to log in?' });
    if (prompts.isCancel(consent)) throw new CancelledError();
    options.openInBrowser = consent;
    await this.config.runCommand('login', [
      ...(consent ? [] : ['--no-browser']),
      '--timeout',
      '60',
    ]);
  }

  /** An API key is opaque, so its org comes from `/me`. */
  private async whoAmI(context: OrgContext): Promise<{ orgId?: string; email?: string }> {
    const body = await new RestClient(context, { fetch: globalThis.fetch }).request<{
      orgId?: unknown;
      email?: unknown;
    }>('GET', '/me');
    return {
      ...(typeof body?.orgId === 'string' && body.orgId && { orgId: body.orgId }),
      ...(typeof body?.email === 'string' && body.email && { email: body.email }),
    };
  }
}

function sendStdoutToStderr(): () => void {
  const original = process.stdout.write;
  process.stdout.write = ((...writeArgs: Parameters<typeof process.stderr.write>) =>
    process.stderr.write(...writeArgs)) as typeof process.stdout.write;
  return () => {
    process.stdout.write = original;
  };
}
