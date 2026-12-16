import { Flags, type Interfaces } from '@oclif/core';
import { currentAccessToken } from './auth/login.ts';
import { LoginStoreError, loadLogin, type SavedLogin } from './auth/login-store.ts';
import { BaseCommand } from './base-command.ts';
import { type CliConfig, ConfigError, loadConfig } from './config.ts';
import type { Credential } from './credential.ts';
import { EnvVar } from './env.ts';
import { ExitCode } from './exit-codes.ts';
import { loginApiUrlProblem, resolveOrg } from './org.ts';
import { apiUrlFor, type Region, resolveRegion } from './region.ts';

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
    const credential = await this.resolveCredential(flags['api-key']);
    // An empty env var counts as unset (oclif drops it); only a blank flag or a spaces-only var gets here.
    const orgInput = flags.org?.trim();
    if (orgInput === '') {
      this.error('The org is empty.', {
        exit: ExitCode.Usage,
        suggestions: [`Pass an org ID or unset ${EnvVar.Org}.`],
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
    // Without the refused headers, assume the last token handed out was refused.
    let sentToken: string | undefined;
    return {
      credential,
      org,
      region: region.region,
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
    return login.accessToken;
  }

  private apiUrl(credential: Credential, region: Region): string {
    const override = this.apiUrlOverride();
    if (credential.kind === 'apiKey') return apiUrlFor(region, override);

    const problem = loginApiUrlProblem({ apiUrl: credential.apiUrl, region }, override);
    if (problem) {
      this.error(problem, {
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
      this.error('The API key is empty.', {
        exit: ExitCode.Usage,
        suggestions: [`Pass a key or unset ${EnvVar.ApiKey}.`],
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
      if (error instanceof LoginStoreError) {
        this.error(error.message, {
          exit: ExitCode.Auth,
          suggestions: [`Run ${this.config.bin} login.`],
        });
      }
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

/** The token in an Authorization header. Header names are case-insensitive. */
function bearerToken(headers: Record<string, string> | undefined): string | undefined {
  const name = Object.keys(headers ?? {}).find(key => key.toLowerCase() === 'authorization');
  return name ? headers?.[name]?.replace(/^Bearer /, '') : undefined;
}
