import {
  BaseCommand,
  EnvVar,
  ExitCode,
  loadConfig,
  loadLogin,
  loginPath,
  type Region,
  regionFromApiKey,
} from '@fullstory/cli-core';

export type AuthStatus =
  | { credential: 'apiKey'; source: string; region: Region | undefined }
  | {
      credential: 'login';
      email: string | undefined;
      orgs: string[];
      defaultOrg: string | undefined;
      region: Region;
      apiUrl: string;
      storedIn: string;
      loggedInAt: string;
    };

export default class AuthStatusCommand extends BaseCommand {
  static override summary = "Show who you're logged in as and which org commands use.";

  static override description =
    'Reads the saved login and FULLSTORY_API_KEY. It makes no network call.';

  async run(): Promise<AuthStatus> {
    await this.parse(AuthStatusCommand);

    // The env var wins over the saved login, the same way commands pick credentials.
    const apiKey = process.env[EnvVar.ApiKey];
    if (apiKey) {
      const region = regionFromApiKey(apiKey);
      this.log(`Using the API key in ${EnvVar.ApiKey}${region ? ` (${region})` : ''}.`);
      return { credential: 'apiKey', source: EnvVar.ApiKey, region };
    }

    const login = await loadLogin(this.config.configDir).catch((error: Error) =>
      this.error(error.message, { exit: ExitCode.Auth }),
    );
    if (!login) {
      this.error('Not logged in.', {
        exit: ExitCode.Auth,
        suggestions: [`Run ${this.config.bin} login, or set ${EnvVar.ApiKey}.`],
      });
    }

    const config = await loadConfig(this.config.configDir).catch(() => ({}));
    const savedDefault = (config as { defaultOrg?: string }).defaultOrg;
    const defaultOrg =
      process.env[EnvVar.Org] ??
      savedDefault ??
      (login.orgs.length === 1 ? login.orgs[0] : undefined);
    const status: AuthStatus = {
      credential: 'login',
      email: login.email,
      orgs: [...login.orgs],
      defaultOrg,
      region: login.region,
      apiUrl: login.apiUrl,
      storedIn: loginPath(this.config.configDir),
      loggedInAt: new Date(login.signedInAt).toISOString(),
    };

    this.log(`Logged in${login.email ? ` as ${login.email}` : ''} (${login.region}).`);
    this.log(`Orgs: ${login.orgs.join(', ')}`);
    this.log(defaultOrg ? `Commands use org ${defaultOrg}.` : 'Commands need --org.');
    this.log(`Login saved in ${status.storedIn}.`);
    return status;
  }
}
