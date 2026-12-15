import { describe, expect, it } from 'vitest';
import type { Credential } from '../src/credential.ts';
import { loginDefaultOrg, resolveOrg } from '../src/org.ts';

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

describe('loginDefaultOrg', () => {
  const orgs: [string, ...string[]] = ['o-a', 'o-b'];

  it('takes FULLSTORY_ORG first, as commands do', () => {
    expect(loginDefaultOrg(orgs, { env: ' o-b ', configDefault: 'o-a' })).toEqual({ org: 'o-b' });
  });

  it('treats an empty FULLSTORY_ORG as unset, as commands do', () => {
    expect(loginDefaultOrg(orgs, { env: '', configDefault: 'o-a' })).toEqual({ org: 'o-a' });
  });

  it('explains a blank FULLSTORY_ORG, which commands refuse', () => {
    expect(loginDefaultOrg(orgs, { env: '  ', configDefault: 'o-a' })).toEqual({
      org: undefined,
      reason: 'FULLSTORY_ORG is blank.',
    });
  });

  it('explains an org the login does not include', () => {
    expect(loginDefaultOrg(orgs, { env: 'o-z' })).toEqual({
      org: undefined,
      reason: "FULLSTORY_ORG is o-z, which your login doesn't include.",
    });
    expect(loginDefaultOrg(orgs, { configDefault: 'o-z' })).toEqual({
      org: undefined,
      reason: "The saved default org o-z isn't in your login.",
    });
  });

  it('explains a config.json commands cannot read', () => {
    expect(loginDefaultOrg(orgs, { configProblem: 'config.json is not valid JSON.' })).toEqual({
      org: undefined,
      reason: 'config.json is not valid JSON.',
    });
  });

  it('uses the only org, and explains several', () => {
    expect(loginDefaultOrg(['o-a'], {})).toEqual({ org: 'o-a' });
    expect(loginDefaultOrg(orgs, {})).toEqual({
      org: undefined,
      reason: 'Your login has several orgs, so commands need --org.',
    });
  });
});
