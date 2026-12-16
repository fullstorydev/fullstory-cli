import {
  BaseCommand,
  type CliConfig,
  EnvVar,
  ExitCode,
  loadConfig,
  loadLogin,
  loginApiUrlProblem,
  loginDefaultOrg,
  loginPath,
  type Region,
  regionFromApiKey,
  regionMismatchProblem,
  resolveRegion,
} from '@fullstory/cli-core';

export type AuthStatus =
  | { credential: 'apiKey'; source: string; region: Region | undefined }
  | {
      credential: 'login';
      email: string | undefined;
      orgs: string[];
      defaultOrg: string | undefined;
      /** Set when there is no default org. */
      noDefaultOrgReason?: string;
      region: Region;
      apiUrl: string;
      storedIn: string;
      loggedInAt: string;
    };

export default class AuthStatusCommand extends BaseCommand {
  static override summary = "Show who you're logged in as and which org commands use.";

  static override description =
    "Reads the saved login, config.json, FULLSTORY_API_KEY, FULLSTORY_ORG and FULLSTORY_API_URL. It doesn't contact Fullstory.";

  async run(): Promise<AuthStatus> {
    await this.parse(AuthStatusCommand);

    // The env var wins over the saved login, the same way commands pick credentials.
    // oclif drops an empty value, so commands treat it as unset. They refuse a value of only spaces.
    const apiKey = process.env[EnvVar.ApiKey]?.trim();
    if (apiKey === '' && process.env[EnvVar.ApiKey]) {
      this.error('The API key is empty.', {
        exit: ExitCode.Usage,
        suggestions: [`Set a key in ${EnvVar.ApiKey} or unset it.`],
      });
    }
    if (apiKey) {
      // The same checks commands make before they use the key.
      this.apiUrlOverride();
      const org = process.env[EnvVar.Org];
      if (org && !org.trim()) {
        this.error('The org is empty.', {
          exit: ExitCode.Usage,
          suggestions: [`Pass an org ID or unset ${EnvVar.Org}.`],
        });
      }
      const credential = { kind: 'apiKey' as const, apiKey };
      const resolution = resolveRegion(credential, org?.trim());
      if (resolution.status === 'mismatch') {
        const problem = regionMismatchProblem(credential, org?.trim(), resolution);
        this.error(problem.message, { exit: ExitCode.Usage, suggestions: [problem.hint] });
      }
      const region = regionFromApiKey(apiKey);
      this.log(`Using the API key in ${EnvVar.ApiKey}${region ? ` (${region})` : ''}.`);
      return { credential: 'apiKey', source: EnvVar.ApiKey, region };
    }

    const login = await loadLogin(this.config.configDir).catch((error: Error) =>
      this.error(error.message, {
        exit: ExitCode.Auth,
        suggestions: [`Run ${this.config.bin} login.`],
      }),
    );
    if (!login) {
      this.error('Not logged in.', {
        exit: ExitCode.Auth,
        suggestions: [`Run ${this.config.bin} login, or set ${EnvVar.ApiKey}.`],
      });
    }

    const config = await loadConfig(this.config.configDir).then(
      (loaded): CliConfig | Error => loaded,
      (error: Error) => error,
    );
    // Commands refuse a login FULLSTORY_API_URL doesn't match, so no org applies then.
    const apiUrlProblem = loginApiUrlProblem(login, process.env[EnvVar.ApiUrl]);
    const resolved = apiUrlProblem
      ? { org: undefined, reason: apiUrlProblem }
      : loginDefaultOrg(login.orgs, {
          env: process.env[EnvVar.Org],
          configDefault: config instanceof Error ? undefined : config.defaultOrg,
          configProblem: config instanceof Error ? config.message : undefined,
        });
    const defaultOrg = resolved.org;
    const status: AuthStatus = {
      credential: 'login',
      email: login.email,
      orgs: [...login.orgs],
      defaultOrg,
      ...(resolved.org === undefined && { noDefaultOrgReason: resolved.reason }),
      region: login.region,
      apiUrl: login.apiUrl,
      storedIn: loginPath(this.config.configDir),
      loggedInAt: new Date(login.signedInAt).toISOString(),
    };

    this.log(`Logged in${login.email ? ` as ${login.email}` : ''} (${login.region}).`);
    this.log(`Orgs: ${login.orgs.join(', ')}`);
    this.log(
      resolved.org === undefined
        ? `No default org. ${resolved.reason}`
        : `Commands use org ${resolved.org}.`,
    );
    this.log(`Login saved in ${status.storedIn}.`);
    return status;
  }
}
