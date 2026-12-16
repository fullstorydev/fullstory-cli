import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LoginStoreError, loadLogin, type SavedLogin, saveLogin } from '../src/auth/login-store.ts';

// A known temp file name, so the test can plant a link where saveLogin writes.
vi.mock('node:crypto', async importOriginal => ({
  ...(await importOriginal<typeof import('node:crypto')>()),
  randomUUID: () => 'known',
}));

const login: SavedLogin = {
  version: 1,
  apiUrl: 'https://api.example.test',
  region: 'na1',
  authServer: 'https://auth.example.test',
  clientId: 'client',
  accessToken: 'access',
  accessTokenExpiresAt: 0,
  refreshToken: 'refresh',
  email: undefined,
  orgs: ['o-1-na1'],
  signedInAt: 0,
};

let configDir: string;
beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), 'fullstory-login-store-'));
});
afterEach(() => {
  rmSync(configDir, { recursive: true, force: true });
});

describe('saveLogin', () => {
  it('saves a login that loadLogin reads back', async () => {
    await saveLogin(configDir, login);
    expect(await loadLogin(configDir)).toEqual(login);
  });

  it('never writes through a link planted at its temp file', async () => {
    const outside = join(configDir, 'outside.txt');
    writeFileSync(outside, 'untouched');
    symlinkSync(outside, join(configDir, 'credentials.json.known.tmp'));
    await expect(saveLogin(configDir, login)).rejects.toMatchObject({ code: 'EEXIST' });
    expect(readFileSync(outside, 'utf8')).toBe('untouched');
    expect(await loadLogin(configDir)).toBeUndefined();
  });
});

describe('loadLogin', () => {
  it('refuses a login file it cannot read, rather than reading it as no login', async () => {
    mkdirSync(join(configDir, 'credentials.json'));
    const attempt = loadLogin(configDir);
    await expect(attempt).rejects.toBeInstanceOf(LoginStoreError);
    await expect(attempt).rejects.toThrow(`Can't read ${join(configDir, 'credentials.json')}: `);
  });

  it.each([
    ['from a newer CLI', { ...login, version: 2 }],
    ['with no org', { ...login, orgs: [] }],
    ['in an unknown region', { ...login, region: 'xx1' }],
    ['with an expiry that is not a number', { ...login, accessTokenExpiresAt: '2026-12-16' }],
    ['with an org that is not text', { ...login, orgs: [1] }],
    ['with a login time that is not a number', { ...login, signedInAt: '2026-12-16' }],
    ['with a login time past what a date can hold', { ...login, signedInAt: 1e20 }],
    ['with a login time that is not finite', { ...login, signedInAt: null }],
    ['with an empty org', { ...login, orgs: [''] }],
    ['with an org of only spaces', { ...login, orgs: ['o-1-na1', '  '] }],
    ['with an empty access token', { ...login, accessToken: '' }],
    ['with an empty client ID', { ...login, clientId: '' }],
    ['with an empty auth server', { ...login, authServer: '' }],
    ['with an empty API URL', { ...login, apiUrl: '' }],
    ['with an empty refresh token', { ...login, refreshToken: '' }],
  ])('refuses a login %s', async (_case, saved) => {
    writeFileSync(join(configDir, 'credentials.json'), JSON.stringify(saved));
    const attempt = loadLogin(configDir);
    await expect(attempt).rejects.toBeInstanceOf(LoginStoreError);
    await expect(attempt).rejects.toThrow(
      `${join(configDir, 'credentials.json')} is not a login this CLI understands.`,
    );
  });
});
