import { Flags, type Interfaces } from '@oclif/core';
import { currentAccessToken } from './auth/login.ts';
import { LoginStoreError, loadLogin, type SavedLogin } from './auth/login-store.ts';
import { Backends } from './backend/backends.ts';
import { McpClient } from './backend/mcp.ts';
import { RestClient } from './backend/rest.ts';
import { BaseCommand } from './base-command.ts';
import { type CliConfig, ConfigError, loadConfig } from './config.ts';
import type { Credential } from './credential.ts';
import { EnvVar } from './env.ts';
import { ExitCode } from './exit-codes.ts';
import { FullstoryError } from './http.ts';
import type { Region } from './region.ts';
import { resolveTarget, targetEnvInputs } from './target.ts';

/** Header that names the org for a login. The server reads it on every route. */
export const orgHeader = 'Mcp-Param-OrgId';

/** Everything an org-scoped command needs to call Fullstory. */
export interface OrgContext {
  credential: Credential;
  /** Undefined when an API key's own org applies. */
  org: string | undefined;
  region: Region;
  apiUrl: string;
  /**
   * Headers every request needs: the credential, the org for a login, and the user agent.
   * After a 401, pass `refresh` and the headers that were refused to get a new login token.
   */
  requestHeaders(options?: {
    refresh?: boolean;
    /** The headers the server refused. Requests refused the same token share one refresh. */
    refused?: Record<string, string>;
  }): Promise<Record<string, string>>;
}

/** Base for commands that read or change data in one org. */
export abstract class OrgCommand extends BaseCommand {
  static override baseFlags = {
    ...BaseCommand.baseFlags,
    org: Flags.string({
      description: 'Org ID to use. Falls back to the org saved at login.',
      env: EnvVar.Org,
      helpGroup: 'GLOBAL',
    }),
    'api-key': Flags.string({
      description:
        'API key to use instead of the saved login. Prefer the env var: flag values show up in shell history.',
      env: EnvVar.ApiKey,
      helpGroup: 'GLOBAL',
    }),
  };

  protected async resolveOrgContext(
    flags: Interfaces.InferredFlags<typeof OrgCommand.baseFlags>,
  ): Promise<OrgContext> {
    const apiKey = flags['api-key'];
    // With a key, the saved login and config.json are never read, so a broken one can't fail a CI job.
    const login = apiKey === undefined ? await this.savedLogin() : undefined;
    const config = login && !(login instanceof LoginStoreError) ? await this.savedConfig() : {};
    const target = resolveTarget({
      apiKey,
      org: flags.org,
      apiUrlOverride: targetEnvInputs(process.env).apiUrlOverride,
      login,
      config,
      bin: this.config.bin,
    });
    if (!target.ok) {
      const { problem } = target;
      this.error(problem.message, {
        exit: problem.exitCode,
        ...(problem.hint && { suggestions: [problem.hint] }),
      });
    }
    const { credential, org, region, apiUrl } = target;
    // Without the refused headers, assume the last token handed out was refused.
    let sentToken: string | undefined;
    return {
      credential,
      org,
      region,
      apiUrl,
      requestHeaders: async options => {
        const refresh = options?.refresh ?? false;
        const refusedToken = bearerToken(options?.refused) ?? sentToken;
        const token = await this.accessToken(
          credential,
          refresh ? refusedToken : undefined,
          refresh,
        );
        sentToken = token;
        return {
          'User-Agent': this.userAgent,
          Authorization: `Bearer ${token}`,
          ...(credential.kind === 'login' && org && { [orgHeader]: org }),
        };
      },
    };
  }

  /** Runs capabilities for this org on the backend that serves each one. */
  protected backendsFor(context: OrgContext): Backends {
    const fetch = globalThis.fetch;
    return new Backends({
      transports: {
        mcp: new McpClient(context, {
          fetch,
          clientVersion: this.config.version,
          keepDataMarks: this.outputMode.agent !== undefined,
        }),
        rest: new RestClient(context, { fetch }),
      },
      env: process.env,
      log: message => this.debug(message),
      // Not `warn`: it wraps long lines, and the report must stay one line.
      report: message => this.logToStderr(message),
    });
  }

  private async accessToken(
    credential: Credential,
    rejectedToken: string | undefined,
    refresh: boolean,
  ): Promise<string> {
    if (credential.kind === 'apiKey') return credential.apiKey;
    const login = await currentAccessToken({
      configDir: this.config.configDir,
      fetch: this.fetchWithUserAgent,
      force: refresh,
      rejectedToken,
    });
    // The file is read again on each request. A login saved meanwhile may be for another API or
    // region, and its token must not go to the API this command started with.
    if (login.apiUrl !== credential.apiUrl || login.region !== credential.region) {
      throw new FullstoryError('Your login changed while this command ran.', {
        exitCode: ExitCode.Auth,
        hint: 'Run the command again.',
      });
    }
    return login.accessToken;
  }

  /** The saved login, or the error that says it is damaged. Other read errors are thrown. */
  private async savedLogin(): Promise<SavedLogin | LoginStoreError | undefined> {
    try {
      return await loadLogin(this.config.configDir);
    } catch (error) {
      if (error instanceof LoginStoreError) return error;
      throw error;
    }
  }

  /** config.json, or the error that says it can't be used. */
  private async savedConfig(): Promise<CliConfig | ConfigError> {
    try {
      return await loadConfig(this.config.configDir);
    } catch (error) {
      if (error instanceof ConfigError) return error;
      throw error;
    }
  }
}

/** The token in an Authorization header. Header names are case-insensitive. */
function bearerToken(headers: Record<string, string> | undefined): string | undefined {
  const name = Object.keys(headers ?? {}).find(key => key.toLowerCase() === 'authorization');
  return name ? headers?.[name]?.replace(/^Bearer /, '') : undefined;
}
