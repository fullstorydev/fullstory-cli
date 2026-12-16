import { describe, expect, it } from 'vitest';
import type { Credential } from '../src/credential.ts';
import {
  apiUrlFor,
  expectedLoginRegion,
  isSafeApiUrl,
  regionFromApiKey,
  regionFromOrgId,
  resolveRegion,
} from '../src/region.ts';

describe('expectedLoginRegion', () => {
  it.each([
    ['eu1', undefined, 'eu1'],
    ['eu1', 'http://127.0.0.1:1', 'eu1'],
    [undefined, undefined, 'na1'],
    [undefined, 'http://127.0.0.1:1', undefined],
  ] as const)('--region %s with FULLSTORY_API_URL %s is %s', (requested, override, region) => {
    expect(expectedLoginRegion(requested, override)).toBe(region);
  });
});

describe('regionFromOrgId', () => {
  it.each([
    ['o-1G1-eu1', 'eu1'],
    ['o-1G1-na1', 'na1'],
    ['o-1G1', 'na1'],
  ])('%s is %s', (orgId, region) => {
    expect(regionFromOrgId(orgId)).toBe(region);
  });
});

describe('regionFromApiKey', () => {
  it.each([
    ['eu1.abc', 'eu1'],
    ['na1.abc', 'na1'],
    ['abc', undefined],
  ])('%s is %s', (apiKey, region) => {
    expect(regionFromApiKey(apiKey)).toBe(region);
  });
});

describe('resolveRegion', () => {
  const apiKey = (key: string): Credential => ({ kind: 'apiKey', apiKey: key });
  const login: Credential = {
    kind: 'login',
    orgs: ['o-1-eu1'],
    region: 'eu1',
    apiUrl: 'https://api.eu1.fullstory.com',
    email: undefined,
  };

  it('uses the API key region when there is no org', () => {
    expect(resolveRegion(apiKey('eu1.abc'), undefined)).toEqual({
      status: 'resolved',
      region: 'eu1',
    });
  });

  it('uses the login region', () => {
    expect(resolveRegion(login, 'o-1-eu1')).toEqual({ status: 'resolved', region: 'eu1' });
    expect(resolveRegion(login, undefined)).toEqual({ status: 'resolved', region: 'eu1' });
  });

  it('reports an org outside the login region', () => {
    expect(resolveRegion(login, 'o-2-na1')).toEqual({
      status: 'mismatch',
      credentialRegion: 'eu1',
      orgRegion: 'na1',
    });
  });

  it('agrees when the key and the org are in the same region', () => {
    expect(resolveRegion(apiKey('eu1.abc'), 'o-1-eu1')).toEqual({
      status: 'resolved',
      region: 'eu1',
    });
  });

  it('reports a key and an org from different regions', () => {
    expect(resolveRegion(apiKey('na1.abc'), 'o-1-eu1')).toEqual({
      status: 'mismatch',
      credentialRegion: 'na1',
      orgRegion: 'eu1',
    });
  });

  it('falls back to the org, then na1, for a key without a region prefix', () => {
    expect(resolveRegion(apiKey('abc'), 'o-1-eu1')).toEqual({ status: 'resolved', region: 'eu1' });
    expect(resolveRegion(apiKey('abc'), undefined)).toEqual({ status: 'resolved', region: 'na1' });
  });
});

describe('apiUrlFor', () => {
  it('maps each region to its public host', () => {
    expect(apiUrlFor('na1')).toBe('https://api.fullstory.com');
    expect(apiUrlFor('eu1')).toBe('https://api.eu1.fullstory.com');
  });

  it('lets FULLSTORY_API_URL win, without a trailing slash', () => {
    expect(apiUrlFor('eu1', 'https://api.example.test/')).toBe('https://api.example.test');
  });
});

describe('isSafeApiUrl', () => {
  it.each([
    ['https://api.example.test', true],
    ['http://localhost:8080', true],
    ['http://127.0.0.1:8080', true],
    ['http://[::1]:8080', true],
    ['http://api.example.test', false],
    // Hosts that only start like a local one.
    ['http://localhost.evil.test', false],
    ['http://localhost@evil.test', false],
    ['http://127.0.0.1.evil.test', false],
    ['http://[::1].evil.test', false],
    ['ftp://api.example.test', false],
    ['not a url', false],
  ])('%s is %s', (value, expected) => {
    expect(isSafeApiUrl(value)).toBe(expected);
  });
});
