import type { Credential } from './credential.ts';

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
 * --org, FULLSTORY_ORG, the saved default, then the only org on the token.
 * An API key belongs to one org, so the saved default never applies to it.
 */
export function resolveOrg(credential: Credential, inputs: OrgInputs): OrgResolution {
  if (inputs.flagOrEnv) return { status: 'resolved', org: inputs.flagOrEnv };
  if (credential.kind === 'apiKey') return { status: 'implicit' };
  if (inputs.configDefault) return { status: 'resolved', org: inputs.configDefault };

  const [onlyOrg, ...otherOrgs] = credential.orgs;
  if (otherOrgs.length === 0) return { status: 'resolved', org: onlyOrg };
  return { status: 'ambiguous', choices: credential.orgs };
}
