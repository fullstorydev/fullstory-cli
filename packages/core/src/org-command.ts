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
import { resolveOrg } from './org.ts';
import { apiUrlFor, type Region, resolveRegion } from './region.ts';

/** Header that picks the org for a login with several orgs. The server reads it on every route. */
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
   * Pass `refresh` after a 401 to get a new login token.
   */
  requestHeaders(options?: { refresh?: boolean }): Promise<Record<string, string>>;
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
    const credential = await this.resolveCredential(flags['api-key']);
    // An empty env var counts as unset (oclif drops it); only a blank flag or a spaces-only var gets here.
    const orgInput = flags.org?.trim();
    if (orgInput === '') {
      this.error('The org is empty. Pass an org ID or unset FULLSTORY_ORG.', {
        exit: ExitCode.Usage,
      });
    }
    const resolution = resolveOrg(credential, {
      flagOrEnv: orgInput,
      configDefault: (await this.configFor(credential)).defaultOrg,
    });

    if (resolution.status === 'ambiguous') {
      this.error(`Several orgs are available: ${resolution.choices.join(', ')}.`, {
        exit: ExitCode.Usage,
        suggestions: [`Pass --org or set ${EnvVar.Org} to one of them.`],
      });
    }

    const org = resolution.status === 'resolved' ? resolution.org : undefined;
    if (credential.kind === 'login' && org && !credential.orgs.includes(org)) {
      this.error(`Your login doesn't include org ${org}.`, {
        exit: ExitCode.Auth,
        suggestions: [
          `Use one of ${credential.orgs.join(', ')}, or run ${this.config.bin} login and allow ${org}.`,
        ],
      });
    }

    const region = resolveRegion(credential, org);
    if (region.status === 'mismatch') {
      const holder = credential.kind === 'login' ? 'Your login' : 'The API key';
      this.error(
        `${holder} is for ${region.credentialRegion}, but org ${org} is in ${region.orgRegion}.`,
        {
          exit: ExitCode.Usage,
          suggestions: [
            `Use an org in ${region.credentialRegion}, or credentials from ${region.orgRegion}.`,
          ],
        },
      );
    }

    const apiUrl = this.apiUrl(credential, region.region);
    return {
      credential,
      org,
      region: region.region,
      apiUrl,
      requestHeaders: async options => ({
        'User-Agent': this.userAgent,
        ...(await this.authHeaders(credential, org, options?.refresh ?? false)),
      }),
    };
  }

  /** Runs capabilities for this org on the backend that serves each one. */
  protected backendsFor(context: OrgContext): Backends {
    const fetch = globalThis.fetch;
    return new Backends({
      transports: {
        mcp: new McpClient(context, { fetch, clientVersion: this.config.version }),
        rest: new RestClient(context, { fetch }),
      },
      env: process.env,
      log: message => this.debug(message),
    });
  }

  private async authHeaders(
    credential: Credential,
    org: string | undefined,
    refresh: boolean,
  ): Promise<Record<string, string>> {
    if (credential.kind === 'apiKey') return { Authorization: `Bearer ${credential.apiKey}` };
    const login = await currentAccessToken({
      configDir: this.config.configDir,
      fetch: globalThis.fetch,
      force: refresh,
    });
    return {
      Authorization: `Bearer ${login.accessToken}`,
      ...(org && { [orgHeader]: org }),
    };
  }

  private apiUrl(credential: Credential, region: Region): string {
    const override = this.apiUrlOverride();
    if (credential.kind === 'apiKey') return apiUrlFor(region, override);

    // A login's tokens only work on the API it came from.
    if (override && apiUrlFor(region, override) !== credential.apiUrl) {
      this.error(`You logged in to ${credential.apiUrl}, but ${EnvVar.ApiUrl} is ${override}.`, {
        exit: ExitCode.Usage,
        suggestions: [`Unset ${EnvVar.ApiUrl}, or run ${this.config.bin} login again.`],
      });
    }
    return credential.apiUrl;
  }

  private async resolveCredential(apiKeyInput: string | undefined): Promise<Credential> {
    // Secrets pasted into CI often carry a trailing newline.
    const apiKey = apiKeyInput?.trim();
    if (apiKey === '') {
      this.error('The API key is empty. Pass a key or unset FULLSTORY_API_KEY.', {
        exit: ExitCode.Usage,
      });
    }
    if (apiKey) return { kind: 'apiKey', apiKey };
    const login = await this.savedLogin();
    if (login) {
      return {
        kind: 'login',
        orgs: login.orgs,
        region: login.region,
        apiUrl: login.apiUrl,
        email: login.email,
      };
    }
    this.error('Not logged in.', {
      exit: ExitCode.Auth,
      suggestions: [`Run ${this.config.bin} login, or set ${EnvVar.ApiKey}.`],
    });
  }

  private async savedLogin(): Promise<SavedLogin | undefined> {
    try {
      return await loadLogin(this.config.configDir);
    } catch (error) {
      if (error instanceof LoginStoreError) this.error(error.message, { exit: ExitCode.Auth });
      throw error;
    }
  }

  /** An API key ignores config.json (only --org or FULLSTORY_ORG override its org), so a stray file can't break a CI job. */
  private async configFor(credential: Credential): Promise<CliConfig> {
    if (credential.kind === 'apiKey') return {};
    try {
      return await loadConfig(this.config.configDir);
    } catch (error) {
      if (error instanceof ConfigError) this.error(error.message, { exit: ExitCode.Usage });
      throw error;
    }
  }
}
