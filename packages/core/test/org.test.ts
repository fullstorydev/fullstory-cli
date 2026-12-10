import { describe, expect, it } from 'vitest';
import type { Credential } from '../src/credential.ts';
import { resolveOrg } from '../src/org.ts';

const apiKey: Credential = { kind: 'apiKey', apiKey: 'na1.key' };
const login = (...orgs: [string, ...string[]]): Credential => ({
  kind: 'login',
  orgs,
  region: 'na1',
  apiUrl: 'https://api.fullstory.com',
  email: undefined,
});

describe('resolveOrg', () => {
  it('prefers --org or FULLSTORY_ORG over everything else', () => {
    expect(resolveOrg(login('o-a', 'o-b'), { flagOrEnv: 'o-c', configDefault: 'o-a' })).toEqual({
      status: 'resolved',
      org: 'o-c',
    });
  });

  it('uses the saved default next', () => {
    expect(resolveOrg(login('o-a', 'o-b'), { configDefault: 'o-b' })).toEqual({
      status: 'resolved',
      org: 'o-b',
    });
  });

  it('uses the only org on the token last', () => {
    expect(resolveOrg(login('o-a'), {})).toEqual({ status: 'resolved', org: 'o-a' });
  });

  it('reports the choices when several orgs remain', () => {
    expect(resolveOrg(login('o-a', 'o-b'), {})).toEqual({
      status: 'ambiguous',
      choices: ['o-a', 'o-b'],
    });
  });

  it("lets an API key use its own org and ignores the login's saved default", () => {
    expect(resolveOrg(apiKey, { configDefault: 'o-a' })).toEqual({ status: 'implicit' });
    expect(resolveOrg(apiKey, { flagOrEnv: 'o-b' })).toEqual({ status: 'resolved', org: 'o-b' });
  });
});
