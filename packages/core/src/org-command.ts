import { Flags, type Interfaces } from '@oclif/core';
import { BaseCommand } from './base-command.ts';
import { type CliConfig, ConfigError, loadConfig } from './config.ts';
import type { Credential } from './credential.ts';
import { EnvVar } from './env.ts';
import { ExitCode } from './exit-codes.ts';
import { resolveOrg } from './org.ts';
import { apiUrlFor, isSafeApiUrl, type Region, resolveRegion } from './region.ts';

/** Everything an org-scoped command needs to call Fullstory. */
export interface OrgContext {
  credential: Credential;
  /** Undefined when an API key's own org applies. */
  org: string | undefined;
  region: Region;
  apiUrl: string;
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
    const credential = this.resolveCredential(flags['api-key']);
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
    const region = resolveRegion(credential, org);
    if (region.status === 'mismatch') {
      this.error(
        `The API key is for ${region.keyRegion}, but org ${org} is in ${region.orgRegion}.`,
        {
          exit: ExitCode.Usage,
          suggestions: [
            `Use an org in ${region.keyRegion}, or an API key from ${region.orgRegion}.`,
          ],
        },
      );
    }

    return { credential, org, region: region.region, apiUrl: this.apiUrl(region.region) };
  }

  /** FULLSTORY_API_URL receives the credential, so it must not be plain HTTP off this machine. */
  private apiUrl(region: Region): string {
    const override = process.env[EnvVar.ApiUrl];
    if (override && !isSafeApiUrl(override)) {
      this.error(`${EnvVar.ApiUrl} must be an https URL.`, {
        exit: ExitCode.Usage,
        suggestions: ['Use https://, or http:// only for localhost.'],
      });
    }
    return apiUrlFor(region, override);
  }

  private resolveCredential(apiKeyInput: string | undefined): Credential {
    // Secrets pasted into CI often carry a trailing newline.
    const apiKey = apiKeyInput?.trim();
    if (apiKey === '') {
      this.error('The API key is empty.', {
        exit: ExitCode.Usage,
        suggestions: [`Pass a key or unset ${EnvVar.ApiKey}.`],
      });
    }
    if (apiKey) return { kind: 'apiKey', apiKey };
    this.error('No credentials found.', {
      exit: ExitCode.Auth,
      suggestions: [`Pass --api-key or set ${EnvVar.ApiKey}.`],
    });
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
