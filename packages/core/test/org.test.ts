import { describe, expect, it } from 'vitest';
import type { Credential } from '../src/credential.ts';
import { commandOrgs, loginDefaultOrg, resolveOrg } from '../src/org.ts';

const apiKey: Credential = { kind: 'apiKey', apiKey: 'na1.key' };
const login = (...orgs: [string, ...string[]]): Extract<Credential, { kind: 'login' }> => ({
  kind: 'login',
  orgs,
  region: 'na1',
  apiUrl: 'https://api.fullstory.com',
  email: undefined,
});

describe('commandOrgs', () => {
  it('is the orgs in the login region, or every org when none is', () => {
    expect(commandOrgs({ ...login('o-1-na1', 'o-2-eu1', 'o-3-na1'), region: 'na1' })).toEqual([
      'o-1-na1',
      'o-3-na1',
    ]);
    expect(commandOrgs({ ...login('o-1-na1'), region: 'eu1' })).toEqual(['o-1-na1']);
  });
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

  it('only considers orgs in the login region', () => {
    const twoRegions: Credential = { ...login('o-1-na1', 'o-2-eu1', 'o-3-na1'), region: 'na1' };
    expect(resolveOrg(twoRegions, {})).toEqual({
      status: 'ambiguous',
      choices: ['o-1-na1', 'o-3-na1'],
    });
    const oneInRegion: Credential = { ...login('o-1-na1', 'o-2-eu1'), region: 'eu1' };
    expect(resolveOrg(oneInRegion, {})).toEqual({ status: 'resolved', org: 'o-2-eu1' });
  });

  it('falls back to every org when none is in the login region', () => {
    const noneInRegion: Credential = { ...login('o-1-na1'), region: 'eu1' };
    expect(resolveOrg(noneInRegion, {})).toEqual({ status: 'resolved', org: 'o-1-na1' });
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
  const login = { orgs, region: 'na1' as const };

  it('takes FULLSTORY_ORG first, as commands do', () => {
    expect(loginDefaultOrg(login, { env: ' o-b ', configDefault: 'o-a' })).toEqual({ org: 'o-b' });
  });

  it('treats an empty FULLSTORY_ORG as unset, as commands do', () => {
    expect(loginDefaultOrg(login, { env: '', configDefault: 'o-a' })).toEqual({ org: 'o-a' });
  });

  it('explains a blank FULLSTORY_ORG, which commands refuse', () => {
    expect(loginDefaultOrg(login, { env: '  ', configDefault: 'o-a' })).toEqual({
      org: undefined,
      reason: 'FULLSTORY_ORG is blank.',
    });
  });

  it('explains an org the login does not include', () => {
    expect(loginDefaultOrg(login, { env: 'o-z' })).toEqual({
      org: undefined,
      reason: "FULLSTORY_ORG is o-z, which your login doesn't include.",
    });
    expect(loginDefaultOrg(login, { configDefault: 'o-z' })).toEqual({
      org: undefined,
      reason: "The saved default org o-z isn't in your login.",
    });
  });

  it('explains a config.json commands cannot read', () => {
    expect(loginDefaultOrg(login, { configProblem: 'config.json is not valid JSON.' })).toEqual({
      org: undefined,
      reason: 'config.json is not valid JSON.',
    });
  });

  it('uses the only org, and explains several', () => {
    expect(loginDefaultOrg({ orgs: ['o-a'], region: 'na1' }, {})).toEqual({ org: 'o-a' });
    expect(loginDefaultOrg(login, {})).toEqual({
      org: undefined,
      reason: 'Your login has several orgs, so commands need --org.',
    });
  });

  it('explains an org in another region than the login, which commands refuse', () => {
    const twoRegions = {
      orgs: ['o-1-na1', 'o-2-eu1'] as [string, ...string[]],
      region: 'na1' as const,
    };
    const reason = 'Your login is for na1, but org o-2-eu1 is in eu1.';
    expect(loginDefaultOrg(twoRegions, { env: 'o-2-eu1' })).toEqual({ org: undefined, reason });
    expect(loginDefaultOrg(twoRegions, { configDefault: 'o-2-eu1' })).toEqual({
      org: undefined,
      reason,
    });
    expect(loginDefaultOrg(twoRegions, { env: 'o-1-na1' })).toEqual({ org: 'o-1-na1' });
  });
});
