import type { Credential } from './credential.ts';
import { EnvVar } from './env.ts';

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

export type LoginDefaultOrg = { org: string } | { org: undefined; reason: string };

/**
 * The org commands use with a login and no --org, for `auth status` and the home page. When there
 * is none, says why, in the same cases where commands would fail or ask for --org.
 */
export function loginDefaultOrg(
  orgs: readonly [string, ...string[]],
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

  const credential: Credential = {
    kind: 'login',
    orgs: [...orgs],
    region: 'na1',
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
  if (orgs.includes(resolution.org)) return { org: resolution.org };
  const reason = env
    ? `${EnvVar.Org} is ${env}, which your login doesn't include.`
    : `The saved default org ${resolution.org} isn't in your login.`;
  return { org: undefined, reason };
}
