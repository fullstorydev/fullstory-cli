import {
  apiUrlFor,
  BaseCommand,
  browserLogin,
  ExitCode,
  isPersonAtTerminal,
  loadConfig,
  loadLogin,
  openBrowser,
  type Region,
  revokeRefreshToken,
  type SavedLogin,
  saveConfig,
  saveLogin,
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
    // Setup passes a longer wait: signing up detours through email verification.
    timeout: Flags.integer({
      description: 'Minutes to wait for the browser login.',
      default: 5,
      min: 1,
      max: 60,
      hidden: true,
    }),
  };

  async run(): Promise<LoginResult> {
    const { flags } = await this.parse(Login);
    const region = flags.region as Region;
    const apiUrl = apiUrlFor(region, this.apiUrlOverride());
    const previous = await loadLogin(this.config.configDir).catch(() => undefined);

    const login = await browserLogin({
      apiUrl,
      region,
      fetch: globalThis.fetch,
      timeoutMs: flags.timeout * 60_000,
      openBrowser: flags['no-browser'] ? undefined : openBrowser,
      onAuthorizeUrl: url => {
        const action = flags['no-browser'] ? 'Open this link' : 'Opening your browser';
        process.stderr.write(`${action} to log in. If it doesn't open, go to:\n\n  ${url}\n\n`);
      },
    });

    // A login we don't keep is ended on the server, so its refresh token can't be used.
    const defaultOrg = await this.pickDefaultOrg(login, flags.org).catch(async error => {
      await this.endLogin(login);
      throw error;
    });
    await saveLogin(this.config.configDir, login);
    await this.saveDefaultOrg(defaultOrg);
    if (previous) await this.endLogin(previous);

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

  private async pickDefaultOrg(
    login: SavedLogin,
    requested: string | undefined,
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

    const config = await loadConfig(this.config.configDir).catch(() => ({}));
    const previousDefault = (config as { defaultOrg?: string }).defaultOrg;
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

  private async saveDefaultOrg(defaultOrg: string | undefined): Promise<void> {
    const config = await loadConfig(this.config.configDir).catch(() => ({}));
    const { defaultOrg: _previous, ...rest } = config as { defaultOrg?: string };
    await saveConfig(this.config.configDir, defaultOrg ? { ...rest, defaultOrg } : rest);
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
