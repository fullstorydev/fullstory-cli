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
  targetEnvInputs,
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
      /**
       * The org commands use without `--org`: FULLSTORY_ORG, the saved default, or the only org
       * in the login's region.
       */
      defaultOrg: string | undefined;
      /** Set when commands would stop, and why. */
      problem?: string;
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

    const fromEnv = targetEnvInputs(process.env);
    const login =
      fromEnv.apiKey === undefined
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
      ...fromEnv,
      login,
      config,
      bin: this.config.bin,
    });
    const problem = target.ok ? undefined : target.problem;
    // With no credential to describe, auth status fails the way commands do.
    if (problem && !target.credential) {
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
