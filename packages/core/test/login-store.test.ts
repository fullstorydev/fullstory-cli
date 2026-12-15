import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadLogin, type SavedLogin, saveLogin } from '../src/auth/login-store.ts';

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
