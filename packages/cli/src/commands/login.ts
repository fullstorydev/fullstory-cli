import {
  apiUrlFor,
  BaseCommand,
  browserLogin,
  type CliConfig,
  ConfigError,
  ExitCode,
  FullstoryError,
  isPersonAtTerminal,
  loadConfig,
  loadLogin,
  openBrowser,
  type Region,
  revokeRefreshToken,
  type SavedLogin,
  saveConfig,
  saveLogin,
  withLoginLock,
} from '@fullstory/cli-core';
import { Flags } from '@oclif/core';

export interface LoginResult {
  email: string | undefined;
  orgs: string[];
  defaultOrg: string | undefined;
  region: Region;
  apiUrl: string;
}

export default class Login extends BaseCommand {
  static override summary = 'Log in to Fullstory in your browser.';

  static override description =
    `Opens your browser, where you log in and pick the orgs the CLI can use. The login lasts 30 days.

Scripts and CI should use an API key in FULLSTORY_API_KEY instead.`;

  static override examples = [
    '<%= config.bin %> login',
    '<%= config.bin %> login --region eu1',
    '<%= config.bin %> login --no-browser',
  ];

  static override flags = {
    region: Flags.string({
      description: 'Fullstory region your account is in.',
      options: ['na1', 'eu1'],
      default: 'na1',
    }),
    'no-browser': Flags.boolean({
      description: "Don't open the browser. Open the printed link yourself.",
    }),
    org: Flags.string({
      description: 'Org to use by default. It must be one you allow in the browser.',
    }),
  };

  async run(): Promise<LoginResult> {
    const { flags } = await this.parse(Login);
    const region = flags.region as Region;
    const apiUrl = apiUrlFor(region, this.apiUrlOverride());
    // Checked first: a login that can't save its default org is not worth a trip to the browser.
    const config = await this.readConfig();

    const login = await browserLogin({
      apiUrl,
      region,
      fetch: globalThis.fetch,
      openBrowser: flags['no-browser'] ? undefined : openBrowser,
      onAuthorizeUrl: url => {
        const action = flags['no-browser'] ? 'Open this link' : 'Opening your browser';
        process.stderr.write(`${action} to log in. If it doesn't open, go to:\n\n  ${url}\n\n`);
      },
    });

    // A login we don't keep is ended on the server, so its refresh token can't be used.
    const { defaultOrg, previous } = await this.keep(login, flags.org, config).catch(
      async error => {
        await this.endLogin(login);
        throw error;
      },
    );
    if (previous) await this.endLogin(previous);
    await this.saveDefaultOrg(defaultOrg);

    const result: LoginResult = {
      email: login.email,
      orgs: [...login.orgs],
      defaultOrg,
      region: login.region,
      apiUrl: login.apiUrl,
    };
    this.log(`Logged in${login.email ? ` as ${login.email}` : ''}.`);
    if (defaultOrg) this.log(`Commands use org ${defaultOrg} unless you pass --org.`);
    else this.log(`Pass --org to pick one of ${login.orgs.join(', ')}.`);
    return result;
  }

  /** Picks the default org and saves the login. Returns the login it replaced. */
  private async keep(
    login: SavedLogin,
    requested: string | undefined,
    config: CliConfig,
  ): Promise<{ defaultOrg: string | undefined; previous: SavedLogin | undefined }> {
    const defaultOrg = await this.pickDefaultOrg(login, requested, config.defaultOrg);
    const previous = await withLoginLock(this.config.configDir, undefined, async () => {
      const replaced = await loadLogin(this.config.configDir).catch(() => undefined);
      await saveLogin(this.config.configDir, login);
      return replaced;
    });
    return { defaultOrg, previous };
  }

  private async pickDefaultOrg(
    login: SavedLogin,
    requested: string | undefined,
    previousDefault: string | undefined,
  ): Promise<string | undefined> {
    if (requested) {
      if (login.orgs.includes(requested)) return requested;
      this.error(`You didn't allow org ${requested} in the browser.`, {
        exit: ExitCode.Auth,
        suggestions: [`Use one of ${login.orgs.join(', ')}, or log in again and allow it.`],
      });
    }
    const [onlyOrg, ...otherOrgs] = login.orgs;
    if (otherOrgs.length === 0) return onlyOrg;

    if (!isPersonAtTerminal(this.outputMode, this.terminal)) {
      return previousDefault && login.orgs.includes(previousDefault) ? previousDefault : undefined;
    }

    const { isCancel, select } = await import('@clack/prompts');
    const choice = await select({
      message: 'Which org should commands use by default?',
      options: login.orgs.map(org => ({ value: org, label: org })),
      ...(previousDefault &&
        login.orgs.includes(previousDefault) && {
          initialValue: previousDefault,
        }),
    });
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
    const { defaultOrg: _previous, ...rest } = await this.readConfig();
    try {
      await saveConfig(this.config.configDir, defaultOrg ? { ...rest, defaultOrg } : rest);
    } catch (error) {
      throw new FullstoryError(`Couldn't save the default org: ${(error as Error).message}`, {
        exitCode: ExitCode.Unexpected,
        hint: `Check that ${this.config.configDir} is writable.`,
        cause: error,
      });
    }
  }

  /** Ends a login on the server, for example the one a new login replaces. */
  private async endLogin(login: SavedLogin): Promise<void> {
    if (!login.refreshToken) return;
    await revokeRefreshToken(globalThis.fetch, {
      authServer: login.authServer,
      clientId: login.clientId,
      refreshToken: login.refreshToken,
    }).catch(() => {});
  }
}
