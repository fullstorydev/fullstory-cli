import type { Credential } from './credential.ts';
import { EnvVar } from './env.ts';
import {
  apiUrlFor,
  isSafeApiUrl,
  type Region,
  regionFromOrgId,
  regionMismatchProblem,
} from './region.ts';

export interface OrgInputs {
  /** --org, or FULLSTORY_ORG through the flag's env fallback. */
  flagOrEnv?: string | undefined;
  /** The default saved at login. */
  configDefault?: string | undefined;
}

export type OrgResolution =
  | { status: 'resolved'; org: string }
  /** An API key without --org: the key's own org applies. */
  | { status: 'implicit' }
  /** A login with several orgs and nothing picks one. */
  | { status: 'ambiguous'; choices: readonly string[] };

/**
 * Picks the org for an org-scoped command, in the documented order:
 * --org, FULLSTORY_ORG, the saved default, then the only org on the token in the login's region.
 * An API key belongs to one org, so the saved default never applies to it.
 */
export function resolveOrg(credential: Credential, inputs: OrgInputs): OrgResolution {
  if (inputs.flagOrEnv) return { status: 'resolved', org: inputs.flagOrEnv };
  if (credential.kind === 'apiKey') return { status: 'implicit' };
  if (inputs.configDefault) return { status: 'resolved', org: inputs.configDefault };

  const orgs = commandOrgs(credential);
  const [onlyOrg, ...otherOrgs] = orgs;
  if (onlyOrg && otherOrgs.length === 0) return { status: 'resolved', org: onlyOrg };
  return { status: 'ambiguous', choices: orgs };
}

/**
 * The orgs commands offer with a login: those in its region, since commands refuse the others.
 * With none in the region, every org, so the command can say which region each is in.
 */
export function commandOrgs(login: { orgs: readonly string[]; region: Region }): string[] {
  const inRegion = orgsInRegion(login);
  return inRegion.length > 0 ? inRegion : [...login.orgs];
}

/** The login's orgs in the login's region. */
export function orgsInRegion(login: { orgs: readonly string[]; region: Region }): string[] {
  return login.orgs.filter(org => regionFromOrgId(org) === login.region);
}

export type LoginDefaultOrg = { org: string } | { org: undefined; reason: string };

/**
 * The org commands use with a login and no --org, for `auth status` and the home page. When there
 * is none, says why, in the same cases where commands would fail or ask for --org.
 */
export function loginDefaultOrg(
  login: { orgs: readonly [string, ...string[]]; region: Region },
  inputs: {
    /** FULLSTORY_ORG as is. oclif drops an empty value, so commands treat it as unset. */
    env?: string | undefined;
    configDefault?: string | undefined;
    /** Why config.json can't be read. Commands with a login fail until it is fixed. */
    configProblem?: string | undefined;
  },
): LoginDefaultOrg {
  const env = inputs.env?.trim();
  if (inputs.env && !env) return { org: undefined, reason: `${EnvVar.Org} is blank.` };
  if (inputs.configProblem) return { org: undefined, reason: inputs.configProblem };

  const { orgs, region } = login;
  const credential: Credential = {
    kind: 'login',
    orgs: [...orgs],
    region,
    apiUrl: '',
    email: undefined,
  };
  const resolution = resolveOrg(credential, {
    flagOrEnv: env,
    configDefault: inputs.configDefault,
  });
  if (resolution.status !== 'resolved') {
    return { org: undefined, reason: 'Your login has several orgs, so commands need --org.' };
  }
  const org = resolution.org;
  if (!orgs.includes(org)) {
    const reason = env
      ? `${EnvVar.Org} is ${env}, which your login doesn't include.`
      : `The saved default org ${org} isn't in your login.`;
    return { org: undefined, reason };
  }
  const orgRegion = regionFromOrgId(org);
  if (orgRegion !== region) {
    const problem = regionMismatchProblem(credential, org, { credentialRegion: region, orgRegion });
    return { org: undefined, reason: problem.message };
  }
  return { org };
}

/**
 * Why commands can't use a login with this FULLSTORY_API_URL, or undefined when they can. A login's
 * tokens only work on the API it came from, and the credential must not go over plain HTTP.
 */
export function loginApiUrlProblem(
  login: { apiUrl: string; region: Region },
  override: string | undefined,
): string | undefined {
  if (!override) return undefined;
  if (!isSafeApiUrl(override)) return `${EnvVar.ApiUrl} must be an https URL.`;
  if (apiUrlFor(login.region, override) === login.apiUrl) return undefined;
  return `You logged in to ${login.apiUrl}, but ${EnvVar.ApiUrl} is ${override}.`;
}
