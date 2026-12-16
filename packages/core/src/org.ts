import type { Credential } from './credential.ts';
import { type Region, regionFromOrgId } from './region.ts';

export interface OrgInputs {
  /** --org, or FULLSTORY_ORG through the flag's env fallback. */
  flagOrEnv?: string | undefined;
  /** The default saved at login. */
  configDefault?: string | undefined;
}

/** Where a resolved org came from: --org or FULLSTORY_ORG, the saved default, or the only org offered. */
export type OrgSource = 'input' | 'saved' | 'only';

export type OrgResolution =
  | { status: 'resolved'; org: string; source: OrgSource }
  /** An API key without --org: the key's own org applies. */
  | { status: 'implicit' }
  /** A login with several orgs and nothing picks one. */
  | { status: 'ambiguous'; choices: readonly string[] };

/**
 * Picks the org for an org-scoped command, in the documented order:
 * --org, FULLSTORY_ORG, the saved default, then the only org commands offer: the only one in the
 * login's region, or the only one at all when none is in it.
 * An API key belongs to one org, so the saved default never applies to it.
 */
export function resolveOrg(credential: Credential, inputs: OrgInputs): OrgResolution {
  if (inputs.flagOrEnv) return { status: 'resolved', org: inputs.flagOrEnv, source: 'input' };
  if (credential.kind === 'apiKey') return { status: 'implicit' };
  if (inputs.configDefault) {
    return { status: 'resolved', org: inputs.configDefault, source: 'saved' };
  }

  const orgs = commandOrgs(credential);
  const [onlyOrg, ...otherOrgs] = orgs;
  if (onlyOrg && otherOrgs.length === 0) {
    return { status: 'resolved', org: onlyOrg, source: 'only' };
  }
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
