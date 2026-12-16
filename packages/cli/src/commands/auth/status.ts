import {
  BaseCommand,
  ConfigError,
  EnvVar,
  LoginStoreError,
  loadConfig,
  loadLogin,
  loginPath,
  type Region,
  regionFromApiKey,
  resolveTarget,
  type SavedLogin,
} from '@fullstory/cli-core';

export type AuthStatus =
  | {
      credential: 'apiKey';
      source: string;
      region: Region | undefined;
      /** FULLSTORY_ORG, when commands would use it. */
      org?: string;
      /** Set when commands would stop, and why. */
      problem?: string;
    }
  | {
      credential: 'login';
      email: string | undefined;
      orgs: string[];
      defaultOrg: string | undefined;
      /** Set when there is no default org: why commands would stop. */
      problem?: string;
      region: Region;
      apiUrl: string;
      storedIn: string;
      loggedInAt: string;
    };

/** Problems that leave nothing to describe, so `auth status` fails the way commands do. */
const noCredential = new Set(['blank-key', 'not-logged-in', 'damaged-login']);

export default class AuthStatusCommand extends BaseCommand {
  static override summary = "Show who you're logged in as and which org commands use.";

  static override description =
    "Reads the saved login, config.json, FULLSTORY_API_KEY, FULLSTORY_ORG and FULLSTORY_API_URL. It doesn't contact Fullstory.";

  async run(): Promise<AuthStatus> {
    await this.parse(AuthStatusCommand);

    // oclif drops an empty env value, so commands treat it as unset.
    const apiKey = process.env[EnvVar.ApiKey] || undefined;
    const login =
      apiKey === undefined
        ? await loadLogin(this.config.configDir).catch((error: unknown) => {
            if (error instanceof LoginStoreError) return error;
            throw error;
          })
        : undefined;
    const config =
      login && !(login instanceof LoginStoreError)
        ? await loadConfig(this.config.configDir).catch((error: unknown) => {
            if (error instanceof ConfigError) return error;
            throw error;
          })
        : {};
    // The same answer commands get, read from the env vars alone: status has no --org or --api-key.
    const target = resolveTarget({
      apiKey,
      org: process.env[EnvVar.Org] || undefined,
      apiUrlOverride: process.env[EnvVar.ApiUrl],
      login,
      config,
      bin: this.config.bin,
    });
    const problem = target.ok ? undefined : target.problem;
    if (problem && noCredential.has(problem.kind)) {
      this.error(problem.message, {
        exit: problem.exitCode,
        ...(problem.hint && { suggestions: [problem.hint] }),
      });
    }

    if (target.credential?.kind === 'apiKey') {
      const region = regionFromApiKey(target.credential.apiKey);
      const org = target.ok ? target.org : undefined;
      this.log(`Using the API key in ${EnvVar.ApiKey}${region ? ` (${region})` : ''}.`);
      if (org) this.log(`Commands use org ${org}.`);
      if (problem) this.log(`Commands would fail: ${problem.reason}`);
      return {
        credential: 'apiKey',
        source: EnvVar.ApiKey,
        region,
        ...(org && { org }),
        ...(problem && { problem: problem.reason }),
      };
    }

    // Only a saved login is left: the problems above cover a missing or damaged one.
    const saved = login as SavedLogin;
    const defaultOrg = target.ok ? target.org : undefined;
    const status: AuthStatus = {
      credential: 'login',
      email: saved.email,
      orgs: [...saved.orgs],
      defaultOrg,
      ...(problem && { problem: problem.reason }),
      region: saved.region,
      apiUrl: saved.apiUrl,
      storedIn: loginPath(this.config.configDir),
      loggedInAt: new Date(saved.signedInAt).toISOString(),
    };

    this.log(`Logged in${saved.email ? ` as ${saved.email}` : ''} (${saved.region}).`);
    this.log(`Orgs: ${saved.orgs.join(', ')}`);
    this.log(problem ? `No default org. ${problem.reason}` : `Commands use org ${defaultOrg}.`);
    this.log(`Login saved in ${status.storedIn}.`);
    return status;
  }
}
