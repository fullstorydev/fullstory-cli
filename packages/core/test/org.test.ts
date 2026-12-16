import { describe, expect, it } from 'vitest';
import type { Credential } from '../src/credential.ts';
import { commandOrgs, resolveOrg } from '../src/org.ts';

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
      source: 'input',
    });
  });

  it('uses the saved default next', () => {
    expect(resolveOrg(login('o-a', 'o-b'), { configDefault: 'o-b' })).toEqual({
      status: 'resolved',
      org: 'o-b',
      source: 'saved',
    });
  });

  it('uses the only org commands offer last', () => {
    expect(resolveOrg(login('o-a'), {})).toEqual({
      status: 'resolved',
      org: 'o-a',
      source: 'only',
    });
  });

  it('only considers orgs in the login region', () => {
    const twoRegions: Credential = { ...login('o-1-na1', 'o-2-eu1', 'o-3-na1'), region: 'na1' };
    expect(resolveOrg(twoRegions, {})).toEqual({
      status: 'ambiguous',
      choices: ['o-1-na1', 'o-3-na1'],
    });
    const oneInRegion: Credential = { ...login('o-1-na1', 'o-2-eu1'), region: 'eu1' };
    expect(resolveOrg(oneInRegion, {})).toEqual({
      status: 'resolved',
      org: 'o-2-eu1',
      source: 'only',
    });
  });

  it('falls back to every org when none is in the login region', () => {
    const noneInRegion: Credential = { ...login('o-1-na1'), region: 'eu1' };
    expect(resolveOrg(noneInRegion, {})).toEqual({
      status: 'resolved',
      org: 'o-1-na1',
      source: 'only',
    });
  });

  it('reports the choices when several orgs remain', () => {
    expect(resolveOrg(login('o-a', 'o-b'), {})).toEqual({
      status: 'ambiguous',
      choices: ['o-a', 'o-b'],
    });
  });

  it("lets an API key use its own org and ignores the login's saved default", () => {
    expect(resolveOrg(apiKey, { configDefault: 'o-a' })).toEqual({ status: 'implicit' });
    expect(resolveOrg(apiKey, { flagOrEnv: 'o-b' })).toEqual({
      status: 'resolved',
      org: 'o-b',
      source: 'input',
    });
  });
});
