import { describe, expect, it } from 'vitest';
import { parseAccessToken } from '../src/auth/token.ts';
import { fakeAccessToken } from './support/fake-fullstory.ts';

function tokenWith(payload: object): string {
  return `na1.oauth!x.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;
}

describe('parseAccessToken', () => {
  it('lists every org of a multi-org token', () => {
    const claims = parseAccessToken(fakeAccessToken(['o-a', 'o-b'], 'ana@example.com', 600));
    expect(claims?.orgs).toEqual(['o-a', 'o-b']);
    expect(claims?.email).toBe('ana@example.com');
    expect(claims?.expiresAt).toBeGreaterThan(Date.now());
  });

  it('reads the single org of an older token', () => {
    expect(parseAccessToken(tokenWith({ org_id: 'o-a' }))?.orgs).toEqual(['o-a']);
  });

  it('ignores empty org names, and an orgs claim that is a list', () => {
    expect(parseAccessToken(tokenWith({ orgs: { '': {}, '  ': {}, 'o-a': {} } }))?.orgs).toEqual([
      'o-a',
    ]);
    expect(parseAccessToken(tokenWith({ orgs: ['o-a', 'o-b'] }))?.orgs).toEqual([]);
  });

  it('ignores an empty or odd org_id', () => {
    expect(parseAccessToken(tokenWith({ org_id: '' }))?.orgs).toEqual([]);
    expect(parseAccessToken(tokenWith({ org_id: '  ' }))?.orgs).toEqual([]);
    expect(parseAccessToken(tokenWith({ org_id: 42 }))?.orgs).toEqual([]);
  });

  it('leaves out an exp claim too big for a date', () => {
    const raw = (payload: string) =>
      `na1.oauth!x.${Buffer.from(payload).toString('base64url')}.sig`;
    expect(parseAccessToken(raw('{"exp": 1e999}'))?.expiresAt).toBeUndefined();
    expect(parseAccessToken(tokenWith({ exp: 1e306 }))?.expiresAt).toBeUndefined();
  });

  it('lists an org once when trimming makes two names the same', () => {
    expect(
      parseAccessToken(tokenWith({ orgs: { 'o-1-na1': {}, ' o-1-na1': {}, 'o-2-na1': {} } }))?.orgs,
    ).toEqual(['o-1-na1', 'o-2-na1']);
  });

  it('trims the email and org names', () => {
    const claims = parseAccessToken(tokenWith({ sub: ' ana@example.com ', orgs: { ' o-a ': {} } }));
    expect(claims).toMatchObject({ email: 'ana@example.com', orgs: ['o-a'] });
    expect(parseAccessToken(tokenWith({ org_id: ' o-b ' }))?.orgs).toEqual(['o-b']);
  });

  it('leaves out a subject that is not an email', () => {
    expect(parseAccessToken(tokenWith({ sub: '12345', orgs: {} }))?.email).toBeUndefined();
  });

  it('returns undefined for something that is not a JWT', () => {
    expect(parseAccessToken('not-a-token')).toBeUndefined();
    expect(parseAccessToken('na1.oauth!a.%%%.c')).toBeUndefined();
  });
});
