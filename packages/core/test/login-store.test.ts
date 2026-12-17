import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LoginStoreError,
  loadLogin,
  probeLoginDir,
  type SavedLogin,
  saveLogin,
} from '../src/auth/login-store.ts';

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

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readFile: vi.fn(actual.readFile), rm: vi.fn(actual.rm) };
});

let configDir: string;
beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), 'fullstory-login-store-'));
});
afterEach(() => {
  rmSync(configDir, { recursive: true, force: true });
});

describe('loadLogin orgs', () => {
  it('trims the orgs and lists each once, as the token claims are read', async () => {
    writeFileSync(
      join(configDir, 'credentials.json'),
      JSON.stringify({ ...login, orgs: [' o-1-na1 ', 'o-1-na1', 'o-2-na1'] }),
    );
    expect((await loadLogin(configDir))?.orgs).toEqual(['o-1-na1', 'o-2-na1']);
  });
});

describe('loadLogin text', () => {
  const write = (fields: Record<string, unknown>) =>
    writeFileSync(join(configDir, 'credentials.json'), JSON.stringify({ ...login, ...fields }));

  it('trims the email, API URL and auth server', async () => {
    write({
      email: ' ada@example.test ',
      apiUrl: ' https://api.example.test ',
      authServer: ' https://auth.example.test ',
    });
    expect(await loadLogin(configDir)).toMatchObject({
      email: 'ada@example.test',
      apiUrl: 'https://api.example.test',
      authServer: 'https://auth.example.test',
    });
  });

  it.each([
    ['empty', ''],
    ['only spaces', '   '],
  ])('reads an %s email as none', async (_name, email) => {
    write({ email });
    expect((await loadLogin(configDir))?.email).toBeUndefined();
  });

  it('keeps the client ID and tokens as saved', async () => {
    const opaque = { clientId: ' client ', accessToken: ' access ', refreshToken: ' refresh ' };
    write(opaque);
    expect(await loadLogin(configDir)).toMatchObject(opaque);
  });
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

describe('probeLoginDir', () => {
  it.each([
    ['a broken link at credentials.lock', 'credentials.lock', 'is not a lock file'],
    ['a folder at the takeover guard', 'credentials.lock.takeover', 'is a folder, not a lock file'],
  ])('says %s must be moved first', async (_case, name, says) => {
    const path = join(configDir, name);
    if (name === 'credentials.lock') symlinkSync(join(configDir, 'missing'), path);
    else mkdirSync(path, { recursive: true });
    const attempt = probeLoginDir(configDir);
    await expect(attempt).rejects.toBeInstanceOf(LoginStoreError);
    await expect(attempt).rejects.toMatchObject({
      message: `${path} ${says}.`,
      fixFirst: 'Move or remove it',
    });
  });

  it.each([
    ['credentials.json', 'login'],
    ['credentials.lock', 'lock'],
  ])('says a folder at %s must be moved first', async (name, kind) => {
    mkdirSync(join(configDir, name), { recursive: true });
    const attempt = probeLoginDir(configDir);
    await expect(attempt).rejects.toBeInstanceOf(LoginStoreError);
    await expect(attempt).rejects.toMatchObject({
      message: `${join(configDir, name)} is a folder, not a ${kind} file.`,
      fixFirst: 'Move or remove it',
    });
  });

  it("passes when the dir is writable even if its throwaway file can't be removed", async () => {
    vi.mocked(rm).mockRejectedValueOnce(
      Object.assign(new Error('operation not permitted'), { code: 'EPERM' }),
    );
    await expect(probeLoginDir(configDir)).resolves.toBeUndefined();
  });
});

describe('loadLogin', () => {
  it("keeps Node's message for a read error without a code", async () => {
    vi.mocked(readFile).mockRejectedValueOnce(new Error('the disk went away'));
    await expect(loadLogin(configDir)).rejects.toMatchObject({
      message: `Can't read ${join(configDir, 'credentials.json')}: the disk went away`,
    });
  });

  it.each([
    ['an expiry', 'accessTokenExpiresAt'],
    ['a login time', 'signedInAt'],
  ])('refuses a login with %s too big for a number', async (_case, field) => {
    const text = JSON.stringify({ ...login, [field]: 0 }).replace(
      `"${field}":0`,
      `"${field}":1e999`,
    );
    writeFileSync(join(configDir, 'credentials.json'), text);
    await expect(loadLogin(configDir)).rejects.toBeInstanceOf(LoginStoreError);
  });

  it('refuses a login file it cannot read, rather than reading it as no login', async () => {
    const path = join(configDir, 'credentials.json');
    writeFileSync(path, JSON.stringify(login));
    chmodSync(path, 0o000);
    const attempt = loadLogin(configDir);
    await expect(attempt).rejects.toBeInstanceOf(LoginStoreError);
    await expect(attempt).rejects.toMatchObject({ message: `Can't read ${path} (EACCES).` });
  });

  it.each([
    ['with', true],
    ['without', false],
  ])('refuses a login %s a saved login when its lock must be moved first', async (_case, saved) => {
    if (saved) await saveLogin(configDir, login);
    mkdirSync(join(configDir, 'credentials.lock'));
    await expect(loadLogin(configDir)).rejects.toMatchObject({
      message: `${join(configDir, 'credentials.lock')} is a folder, not a lock file.`,
      fixFirst: 'Move or remove it',
    });
  });

  it('says a folder in place of the login file must be moved first', async () => {
    mkdirSync(join(configDir, 'credentials.json'));
    const attempt = loadLogin(configDir);
    await expect(attempt).rejects.toBeInstanceOf(LoginStoreError);
    await expect(attempt).rejects.toMatchObject({
      message: `${join(configDir, 'credentials.json')} is a folder, not a login file.`,
      fixFirst: 'Move or remove it',
    });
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
    ['with a blank access token', { ...login, accessToken: '  ' }],
    ['with a blank API URL', { ...login, apiUrl: '  ' }],
    ['with a blank client ID', { ...login, clientId: '  ' }],
    ['with a blank auth server', { ...login, authServer: '  ' }],
    ['with a blank refresh token', { ...login, refreshToken: '  ' }],
    ['with an API URL that is not text', { ...login, apiUrl: 5 }],
    ['with an auth server that is not text', { ...login, authServer: 5 }],
    ['with a client ID that is not text', { ...login, clientId: 5 }],
    ['with an access token that is not text', { ...login, accessToken: 5 }],
    ['with a refresh token that is not text', { ...login, refreshToken: 5 }],
    ['with an email that is not text', { ...login, email: 5 }],
    ['that is null', null],
    ['that is a list', []],
    ['that is text', 'text'],
    ['that is a number', 42],
  ])('refuses a login %s', async (_case, saved) => {
    writeFileSync(join(configDir, 'credentials.json'), JSON.stringify(saved));
    const attempt = loadLogin(configDir);
    await expect(attempt).rejects.toBeInstanceOf(LoginStoreError);
    await expect(attempt).rejects.toThrow(
      `${join(configDir, 'credentials.json')} is not a login this CLI understands.`,
    );
  });
});
