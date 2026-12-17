import { LoginStoreError, loginStoreHint, type SavedLogin } from './auth/login-store.ts';
import { type CliConfig, ConfigError } from './config.ts';
import type { Credential } from './credential.ts';
import { EnvVar } from './env.ts';
import { ExitCode } from './exit-codes.ts';
import { textOf } from './http.ts';
import { commandOrgs, type OrgSource, orgsInRegion, resolveOrg } from './org.ts';
import {
  apiUrlFor,
  isSafeApiUrl,
  type Region,
  regionMismatchProblem,
  resolveRegion,
  unsafeApiUrl,
} from './region.ts';

/**
 * The env vars commands read, as oclif hands them to a command: an empty value counts as unset.
 * For screens that have no --api-key or --org flag.
 */
export function targetEnvInputs(
  env: NodeJS.ProcessEnv,
): Pick<TargetInputs, 'apiKey' | 'org' | 'apiUrlOverride'> {
  return {
    apiKey: env[EnvVar.ApiKey] || undefined,
    org: env[EnvVar.Org] || undefined,
    apiUrlOverride: env[EnvVar.ApiUrl] || undefined,
  };
}

/** What a command reads to decide its credential, org, region and API URL. */
export interface TargetInputs {
  /** --api-key, or FULLSTORY_API_KEY through the flag's env fallback, as given. */
  apiKey: string | undefined;
  /** --org, or FULLSTORY_ORG through the flag's env fallback, as given. */
  org: string | undefined;
  /** FULLSTORY_API_URL as given. Spaces around it are ignored. */
  apiUrlOverride: string | undefined;
  /** The saved login, the error from reading a damaged one, or undefined when there is none. */
  login: SavedLogin | LoginStoreError | undefined;
  /** config.json, or the error from reading it. Only a login uses it. */
  config: CliConfig | ConfigError;
  /** The CLI's command name, for hints. */
  bin: string;
}

export type TargetProblemKind =
  | 'blank-key'
  | 'not-logged-in'
  | 'damaged-login'
  | 'blank-org'
  | 'config-unreadable'
  | 'several-orgs'
  | 'org-not-in-login'
  | 'region-mismatch'
  | 'unsafe-api-url'
  | 'api-url-mismatch';

export interface TargetProblem {
  kind: TargetProblemKind;
  /** What a command prints when it stops. */
  message: string;
  hint: string | undefined;
  exitCode: ExitCode;
  /**
   * The same problem worded for `auth status`, the home page and the line after login. Those
   * only read FULLSTORY_ORG, never --org, so an org from input is named as FULLSTORY_ORG.
   */
  reason: string;
}

export type TargetResult =
  | { ok: true; credential: Credential; org: string | undefined; region: Region; apiUrl: string }
  /** `credential` is missing when the problem is the credential itself. */
  | { ok: false; credential: Credential | undefined; problem: TargetProblem };

/**
 * Decides what a command would use, or why it would stop. Commands, `auth status`, the home page
 * and the line after login all ask this one function, so they can't disagree. It reads no files:
 * callers pass what they loaded.
 */
export function resolveTarget(inputs: TargetInputs): TargetResult {
  const found = resolveCredential(inputs);
  if ('problem' in found) return { ok: false, credential: undefined, problem: found.problem };
  const { credential } = found;
  const fail = (problem: TargetProblem): TargetResult => ({ ok: false, credential, problem });

  // An empty env var counts as unset (oclif drops it); only a blank flag or a spaces-only value gets here.
  const orgInput = inputs.org?.trim();
  if (orgInput === '') {
    return fail({
      kind: 'blank-org',
      message: 'The org is empty.',
      hint: `Pass an org ID or unset ${EnvVar.Org}.`,
      exitCode: ExitCode.Usage,
      reason: `${EnvVar.Org} is blank.`,
    });
  }

  // An API key ignores config.json (only --org or FULLSTORY_ORG override its org), so a stray file can't break a CI job.
  let configDefault: string | undefined;
  if (credential.kind === 'login') {
    if (inputs.config instanceof ConfigError) {
      return fail({
        kind: 'config-unreadable',
        message: inputs.config.message,
        hint: undefined,
        exitCode: ExitCode.Usage,
        reason: inputs.config.message,
      });
    }
    // loadConfig trims it already. Trimmed here too for a caller that builds its own config.
    configDefault = textOf(inputs.config.defaultOrg);
  }

  const resolution = resolveOrg(credential, { flagOrEnv: orgInput, configDefault });
  if (resolution.status === 'ambiguous') {
    return fail({
      kind: 'several-orgs',
      message: `Several orgs are available: ${resolution.choices.join(', ')}.`,
      hint: `Pass --org or set ${EnvVar.Org} to one of them.`,
      exitCode: ExitCode.Usage,
      reason: 'Your login has several orgs, so commands need --org.',
    });
  }

  const resolved = resolution.status === 'resolved' ? resolution : undefined;
  const org = resolved?.org;
  if (credential.kind === 'login' && org && !credential.orgs.includes(org)) {
    return fail({
      kind: 'org-not-in-login',
      message: `Your login doesn't include org ${org}.`,
      hint: `Use one of ${commandOrgs(credential).join(', ')}, or run ${inputs.bin} login and allow ${org}.`,
      exitCode: ExitCode.Auth,
      // The only org offered always comes from the login, so it can't be missing from it.
      reason:
        resolved?.source === 'input'
          ? `${EnvVar.Org} is ${org}, which your login doesn't include.`
          : `The saved default org ${org} isn't in your login.`,
    });
  }

  const region = resolveRegion(credential, org);
  if (region.status === 'mismatch') {
    const problem = regionMismatchProblem(credential, org, region);
    return fail({
      kind: 'region-mismatch',
      message: problem.message,
      // With no org in the login's region, only a login in the org's region helps.
      hint:
        credential.kind === 'login' && orgsInRegion(credential).length === 0
          ? `Run ${inputs.bin} login --region ${region.orgRegion}.`
          : problem.hint,
      exitCode: ExitCode.Usage,
      // A mismatch needs an org, so `resolved` is always set here.
      reason: resolved ? regionMismatchReason(credential, resolved, region) : problem.message,
    });
  }

  // FULLSTORY_API_URL receives the credential, so it must not be plain HTTP off this machine.
  // Trimmed like the key and the org. A space would end up inside every request URL.
  const override = inputs.apiUrlOverride?.trim() || undefined;
  if (override && !isSafeApiUrl(override)) {
    return fail({
      kind: 'unsafe-api-url',
      message: unsafeApiUrl.message,
      hint: unsafeApiUrl.hint,
      exitCode: ExitCode.Usage,
      reason: unsafeApiUrl.message,
    });
  }
  if (credential.kind === 'apiKey') {
    return {
      ok: true,
      credential,
      org,
      region: region.region,
      apiUrl: apiUrlFor(region.region, override),
    };
  }
  // A login's tokens only work on the API it came from.
  if (override && apiUrlFor(credential.region, override) !== credential.apiUrl) {
    const message = `You logged in to ${credential.apiUrl}, but ${EnvVar.ApiUrl} is ${override}.`;
    return fail({
      kind: 'api-url-mismatch',
      message,
      hint: `Unset ${EnvVar.ApiUrl}, or run ${inputs.bin} login again.`,
      exitCode: ExitCode.Usage,
      reason: message,
    });
  }
  return { ok: true, credential, org, region: region.region, apiUrl: credential.apiUrl };
}

/** The region mismatch for a status screen. Names where the org came from, so the person knows what to change. */
function regionMismatchReason(
  credential: Credential,
  resolved: { org: string; source: OrgSource },
  mismatch: { credentialRegion: Region; orgRegion: Region },
): string {
  const where = `in ${mismatch.orgRegion}`;
  const subjects: Record<OrgSource, string> = {
    input: `${EnvVar.Org} is ${resolved.org}, ${where}`,
    saved: `The saved default org ${resolved.org} is ${where}`,
    only: `Your login's only org ${resolved.org} is ${where}`,
  };
  const holder = credential.kind === 'login' ? 'your login' : 'the API key';
  return `${subjects[resolved.source]}, but ${holder} is for ${mismatch.credentialRegion}.`;
}

function resolveCredential(
  inputs: TargetInputs,
): { credential: Credential } | { problem: TargetProblem } {
  // Secrets pasted into CI often carry a trailing newline.
  const apiKey = inputs.apiKey?.trim();
  if (apiKey === '') {
    const message = 'The API key is empty.';
    const hint = `Set a key or unset ${EnvVar.ApiKey}.`;
    return {
      problem: { kind: 'blank-key', message, hint, exitCode: ExitCode.Usage, reason: message },
    };
  }
  if (apiKey) return { credential: { kind: 'apiKey', apiKey } };

  const { login } = inputs;
  if (login instanceof LoginStoreError) {
    const hint = loginStoreHint(login, inputs.bin);
    return {
      problem: {
        kind: 'damaged-login',
        message: login.message,
        hint,
        exitCode: ExitCode.Auth,
        reason: login.message,
      },
    };
  }
  if (!login) {
    const message = 'Not logged in.';
    const hint = `Run ${inputs.bin} login, or set ${EnvVar.ApiKey}.`;
    return {
      problem: { kind: 'not-logged-in', message, hint, exitCode: ExitCode.Auth, reason: message },
    };
  }
  const { orgs, region, apiUrl, email } = login;
  return { credential: { kind: 'login', orgs, region, apiUrl, email } };
}
