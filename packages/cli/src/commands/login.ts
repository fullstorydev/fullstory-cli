import { join } from 'node:path';
import {
  apiUrlFor,
  BaseCommand,
  browserLogin,
  type CliConfig,
  ConfigError,
  checkLoginCanBeSaved,
  EnvVar,
  ExitCode,
  errorJson,
  expectedLoginRegion,
  FullstoryError,
  isPersonAtTerminal,
  loadConfig,
  loadLogin,
  openBrowser,
  orgsInRegion,
  type Region,
  regionFromOrgId,
  resolveTarget,
  revokeRefreshToken,
  type SavedLogin,
  saveConfig,
  saveLogin,
  targetEnvInputs,
  withLoginLock,
} from '@fullstory/cli-core';
import { Flags } from '@oclif/core';

// Ending a login on the server is best effort. Don't keep the person waiting on it.
const endLoginTimeoutMs = 3_000;

export interface LoginResult {
  email: string | undefined;
  orgs: string[];
  /**
   * The default org saved in config.json. Unlike in `auth status`, FULLSTORY_ORG doesn't change
   * it.
   */
  defaultOrg: string | undefined;
  region: Region;
  apiUrl: string;
}

export default class Login extends BaseCommand {
  static override summary = 'Log in to Fullstory in your browser.';

  static override description =
    `Opens your browser, where you log in and pick the orgs the CLI can use. The login lasts 30 days from now, however much you use it.

Scripts and CI should use an API key in FULLSTORY_API_KEY instead.`;

  static override examples = [
    '<%= config.bin %> login',
    '<%= config.bin %> login --region eu1',
    '<%= config.bin %> login --no-browser',
    '<%= config.bin %> login --region eu1 --org <org>',
  ];

  static override flags = {
    region: Flags.string({
      description:
        'Fullstory region your account is in. Defaults to na1, or, when FULLSTORY_API_URL is set, to the region of --org or of your first org.',
      options: ['na1', 'eu1'],
    }),
    'no-browser': Flags.boolean({
      description:
        "Don't open the browser. Open the printed link yourself, in a browser on this computer.",
    }),
    org: Flags.string({
      description:
        "Org to use by default. It must be one you allow in the browser, in the login's region.",
    }),
  };

  async run(): Promise<LoginResult> {
    const { flags } = await this.parse(Login);
    const requestedRegion = flags.region as Region | undefined;
    const override = this.apiUrlOverride();
    const expectedRegion = expectedLoginRegion(requestedRegion, override);
    const region = expectedRegion ?? 'na1';
    const apiUrl = apiUrlFor(region, override);
    // Read first: a damaged config.json stops here, before the browser, rather than after.
    const config = await this.readConfig();
    const requestedOrg = flags.org?.trim();
    if (requestedOrg === '') {
      this.error('The org is empty.', {
        exit: ExitCode.Usage,
        suggestions: ['Pass an org ID, or leave out --org.'],
      });
    }

    // Before the browser, so the person doesn't consent to a login that can't be saved.
    await checkLoginCanBeSaved(this.config.configDir);

    const login = await browserLogin({
      apiUrl,
      region,
      fetch: this.fetchWithUserAgent,
      openBrowser: flags['no-browser'] ? undefined : openBrowser,
      onAuthorizeUrl: url => {
        const intro = flags['no-browser']
          ? 'Open this link in a browser on this computer to log in:'
          : "Opening your browser to log in. If it doesn't open, open this link on this computer:";
        process.stderr.write(`${intro}\n\n  ${url}\n\n`);
      },
    });

    // Until the login is saved, Ctrl-C ends it on the server too, at the org prompt or while
    // another command holds the lock.
    const interrupt = new AbortController();
    const onSigint = () => interrupt.abort();
    process.on('SIGINT', onSigint);
    // A login we don't keep is ended on the server, so its refresh token can't be used.
    const { kept, defaultOrg, previous } = await this.keep(
      login,
      requestedOrg,
      config,
      expectedRegion,
      interrupt.signal,
    )
      .catch(async error => {
        await this.endLogin(login);
        if (interrupt.signal.aborted) this.stopWithCtrlC();
        throw error;
      })
      .finally(() => process.off('SIGINT', onSigint));
    try {
      await this.saveDefaultOrg(defaultOrg);
      this.log(`Logged in${login.email ? ` as ${login.email}` : ''}.`);
      this.log(this.whichOrg(kept, defaultOrg));
    } finally {
      // After the new login is shown, so a slow server doesn't hold it back.
      if (previous) await this.endLogin(previous);
    }
    return {
      email: login.email,
      orgs: [...login.orgs],
      defaultOrg,
      region: kept.region,
      apiUrl: kept.apiUrl,
    };
  }

  /** Says which org commands use now, from the same answer commands get. */
  private whichOrg(login: SavedLogin, defaultOrg: string | undefined): string {
    const fromEnv = targetEnvInputs(process.env);
    const target = resolveTarget({
      ...fromEnv,
      login,
      config: defaultOrg ? { defaultOrg } : {},
      bin: this.config.bin,
    });
    const orgs = orgsInRegion(login).join(', ');
    if (target.credential?.kind === 'apiKey') {
      const keyLine = `Commands use ${EnvVar.ApiKey} until you unset it.`;
      return target.ok ? keyLine : `${keyLine} Commands would fail: ${target.problem.reason}`;
    }
    if (!target.ok && !target.credential) {
      return `${target.problem.message} ${target.problem.hint}`;
    }
    if (fromEnv.org) {
      return target.ok
        ? `Commands use org ${target.org} from ${EnvVar.Org} until you unset it.`
        : `${target.problem.reason} Unset it, or set it to one of ${orgs}.`;
    }
    if (target.ok) return `Commands use org ${target.org} unless you pass --org.`;
    return `Commands need --org with one of ${orgs}, or run ${this.config.bin} login --org <org> to save a default.`;
  }

  /** Checks the region, picks the default org and saves the login. Returns the login it replaced. */
  private async keep(
    login: SavedLogin,
    requested: string | undefined,
    config: CliConfig,
    expectedRegion: Region | undefined,
    signal: AbortSignal,
  ): Promise<{
    kept: SavedLogin;
    defaultOrg: string | undefined;
    previous: SavedLogin | undefined;
  }> {
    const kept = this.withOrgRegion(login, expectedRegion, requested);
    const defaultOrg = await this.pickDefaultOrg(kept, requested, config.defaultOrg, signal);
    const previous = await withLoginLock(this.config.configDir, { signal }, async () => {
      const replaced = await loadLogin(this.config.configDir).catch(() => undefined);
      await saveLogin(this.config.configDir, kept);
      return replaced;
    });
    return { kept, defaultOrg, previous };
  }

  /**
   * Saves the login's region: --region, else na1; with only FULLSTORY_API_URL set, that of --org,
   * else that of the first org. Commands refuse an org from another region, so the region must
   * have at least one of the orgs.
   */
  private withOrgRegion(
    login: SavedLogin,
    expected: Region | undefined,
    requested: string | undefined,
  ): SavedLogin {
    const allowed = requested && login.orgs.includes(requested) ? requested : undefined;
    const region = expected ?? regionFromOrgId(allowed ?? login.orgs[0]);
    if (!login.orgs.some(org => regionFromOrgId(org) === region)) {
      const orgRegion = regionFromOrgId(login.orgs[0]);
      this.error(`Your orgs are in ${orgRegion}, but this login is for ${region}.`, {
        exit: ExitCode.Usage,
        suggestions: [`Run ${this.config.bin} login --region ${orgRegion}.`],
      });
    }
    return { ...login, region };
  }

  private async pickDefaultOrg(
    login: SavedLogin,
    requested: string | undefined,
    previousDefault: string | undefined,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    if (requested && !login.orgs.includes(requested)) {
      this.error(`You didn't allow org ${requested} in the browser.`, {
        exit: ExitCode.Auth,
        // The new login is ended, so the next step is another login.
        suggestions: [
          `Run ${this.config.bin} login --org with one of ${orgsInRegion(login).join(', ')}, or allow ${requested} in the browser. Nothing was saved.`,
        ],
      });
    }
    // Commands refuse an org from another region, so only orgs in the login's region can be the default.
    const orgs = orgsInRegion(login);
    if (requested) {
      const orgRegion = regionFromOrgId(requested);
      if (orgRegion === login.region) return requested;
      this.error(`Org ${requested} is in ${orgRegion}, but this login is for ${login.region}.`, {
        exit: ExitCode.Usage,
        suggestions: [
          `Run ${this.config.bin} login --region ${orgRegion} --org ${requested}. Nothing was saved.`,
        ],
      });
    }
    const [onlyOrg, ...otherOrgs] = orgs;
    if (otherOrgs.length === 0) return onlyOrg;

    if (!isPersonAtTerminal(this.outputMode, this.terminal)) {
      return previousDefault && orgs.includes(previousDefault) ? previousDefault : undefined;
    }

    const { isCancel, select } = await import('@clack/prompts');
    // A SIGINT sent to the process, not typed, cancels the prompt as Ctrl-C does (`signal`): the
    // prompt shows the cursor again and the new login is ended. So does the end of input (Ctrl-D):
    // the prompt then never answers, and Node would exit with nothing left to run.
    const stop = new AbortController();
    const cancel = () => stop.abort();
    process.once('beforeExit', cancel);
    const choice = await select({
      message: 'Which org should commands use by default?',
      options: orgs.map(org => ({ value: org, label: org })),
      ...(previousDefault &&
        orgs.includes(previousDefault) && {
          initialValue: previousDefault,
        }),
      signal: AbortSignal.any([signal, stop.signal]),
    }).finally(() => process.off('beforeExit', cancel));
    if (isCancel(choice)) this.exit(ExitCode.Interrupted);
    return choice;
  }

  /** Never replaces a config.json it can't read: that would drop the user's other settings. */
  private async readConfig(): Promise<CliConfig> {
    try {
      return await loadConfig(this.config.configDir);
    } catch (error) {
      if (error instanceof ConfigError) this.error(error.message, { exit: ExitCode.Usage });
      throw error;
    }
  }

  private async saveDefaultOrg(defaultOrg: string | undefined): Promise<void> {
    const { defaultOrg: previous, ...rest } = await this.readConfig();
    // Nothing to change, so a config.json that can't be written doesn't fail the login.
    if (previous === defaultOrg) return;
    try {
      await saveConfig(this.config.configDir, defaultOrg ? { ...rest, defaultOrg } : rest);
    } catch (error) {
      // The login itself is saved by now, so only the default is missing.
      throw new FullstoryError(
        `Logged in, but couldn't save the default org: ${(error as Error).message}`,
        {
          exitCode: ExitCode.Unexpected,
          hint: `Check that ${join(this.config.configDir, 'config.json')} can be written, or pass --org to commands.`,
          cause: error,
        },
      );
    }
  }

  /**
   * Core steps aside while this command listens for SIGINT, so this does what core does on Ctrl-C.
   * No error line is out yet: errors before the login is saved are thrown, not written.
   */
  private stopWithCtrlC(): never {
    const json = this.outputMode.format === 'json';
    if (!json || process.stderr.isTTY) process.stderr.write('\n');
    if (json) {
      process.stderr.write(
        `${JSON.stringify(errorJson(ExitCode.Interrupted, 'Stopped with Ctrl-C.'))}\n`,
      );
    }
    process.exit(ExitCode.Interrupted);
  }

  /** Ends a login on the server, for example the one a new login replaces. */
  private async endLogin(login: SavedLogin): Promise<void> {
    if (!login.refreshToken) return;
    await revokeRefreshToken(this.fetchWithUserAgent, {
      authServer: login.authServer,
      clientId: login.clientId,
      refreshToken: login.refreshToken,
      timeoutMs: endLoginTimeoutMs,
    }).catch(() => {});
  }
}
