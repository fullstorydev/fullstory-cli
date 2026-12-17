import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  browserLogin,
  checkLoginCanBeSaved,
  currentAccessToken,
  withLoginLock,
} from '../src/auth/login.ts';
import { loadLogin, saveLogin } from '../src/auth/login-store.ts';
import { ExitCode } from '../src/exit-codes.ts';
import { FullstoryError } from '../src/http.ts';
import { type FakeFullstory, startFakeFullstory } from './support/fake-fullstory.ts';

let configDir: string;
let fake: FakeFullstory;

beforeEach(async () => {
  configDir = mkdtempSync(join(tmpdir(), 'fullstory-login-'));
  fake = await startFakeFullstory({ orgs: ['o-a-na1', 'o-b-na1'] });
});

afterEach(async () => {
  await fake.close();
  rmSync(configDir, { recursive: true, force: true });
});

/** Plays the browser: follows the consent redirect back to the CLI's loopback listener. */
async function approveInBrowser(url: string): Promise<void> {
  await fetch(url, { redirect: 'follow' });
}

async function logIn() {
  const login = await browserLogin({
    apiUrl: fake.url,
    region: 'na1',
    fetch: globalThis.fetch,
    openBrowser: undefined,
    onAuthorizeUrl: url => void approveInBrowser(url),
  });
  await saveLogin(configDir, login);
  return login;
}

describe('browserLogin', () => {
  it('logs in with PKCE and reads the orgs from the token', async () => {
    const login = await logIn();
    expect(login.orgs).toEqual(['o-a-na1', 'o-b-na1']);
    expect(login.email).toBe('ana@example.com');
    expect(login.refreshToken).toBeDefined();
    expect(login.authServer).toBe(fake.url);
    expect(fake.tokenRequests.authorization_code).toBe(1);
  });

  it('ends a login that has no org on the server', async () => {
    const noOrgs = await startFakeFullstory({ orgs: [] });
    try {
      const attempt = browserLogin({
        apiUrl: noOrgs.url,
        region: 'na1',
        fetch: globalThis.fetch,
        openBrowser: undefined,
        onAuthorizeUrl: url => void approveInBrowser(url),
      });
      await expect(attempt).rejects.toMatchObject({
        exitCode: ExitCode.Auth,
        message: 'The login has no org.',
      });
      expect(noOrgs.revoked).toHaveLength(1);
    } finally {
      await noOrgs.close();
    }
  });

  it("doesn't try to end a login that has no org and no refresh token", async () => {
    const noOrgs = await startFakeFullstory({
      orgs: [],
      withoutRefreshToken: ['authorization_code'],
    });
    try {
      const attempt = browserLogin({
        apiUrl: noOrgs.url,
        region: 'na1',
        fetch: globalThis.fetch,
        openBrowser: undefined,
        onAuthorizeUrl: url => void approveInBrowser(url),
      });
      await expect(attempt).rejects.toMatchObject({ message: 'The login has no org.' });
      expect(noOrgs.revoked).toEqual([]);
    } finally {
      await noOrgs.close();
    }
  });

  it.each([
    ['expires_in', { expiresIn: 300, exp: 900 }, 300],
    ['the exp claim without expires_in', { expiresIn: null, exp: 900 }, 900],
    ['10 minutes without either', { expiresIn: null, exp: null }, 600],
    ['the exp claim when expires_in is too big for a date', { expiresIn: 1e306, exp: 900 }, 900],
    ['10 minutes when both are too big for a date', { expiresIn: 1e306, exp: 1e306 }, 600],
  ])('takes the token expiry from %s', async (_source, lifetime, seconds) => {
    await fake.close();
    fake = await startFakeFullstory({ lifetime });
    const before = Date.now();
    const login = await logIn();
    // The exp claim is in whole seconds.
    expect(login.accessTokenExpiresAt).toBeGreaterThanOrEqual(
      Math.floor(before / 1000) * 1000 + seconds * 1000,
    );
    expect(login.accessTokenExpiresAt).toBeLessThanOrEqual(Date.now() + seconds * 1000);
  });

  it('fails with an auth error when nobody approves in time', async () => {
    const attempt = browserLogin({
      apiUrl: fake.url,
      region: 'na1',
      fetch: globalThis.fetch,
      openBrowser: undefined,
      onAuthorizeUrl: () => {},
      timeoutMs: 50,
    });
    await expect(attempt).rejects.toMatchObject({ exitCode: ExitCode.Auth });
  });
});

describe('checkLoginCanBeSaved', () => {
  it('creates the config dir and leaves nothing in it', async () => {
    const dir = join(configDir, 'new');
    await checkLoginCanBeSaved(dir);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("doesn't wait while another command holds the login lock", async () => {
    writeFileSync(join(configDir, 'credentials.lock'), `${process.pid} ${hostname()} busy`);
    await expect(checkLoginCanBeSaved(configDir)).resolves.toBeUndefined();
  });

  it('exit 1 naming the dir when it is read-only', async () => {
    chmodSync(configDir, 0o500);
    try {
      await expect(checkLoginCanBeSaved(configDir)).rejects.toMatchObject({
        exitCode: ExitCode.Unexpected,
        message: `Couldn't update the login in ${configDir} (EACCES).`,
        hint: `Check that ${configDir} is writable.`,
      });
    } finally {
      chmodSync(configDir, 0o700);
    }
  });
});

describe('withLoginLock', () => {
  it('stops with the abort reason, not a login file problem, when its signal is aborted', async () => {
    writeFileSync(join(configDir, 'credentials.lock'), `${process.pid} ${hostname()} refreshing`);
    const task = async () => 'ran';
    // Node's own AbortError carries a code, which must not read as a file error.
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 200);
    const waiting = withLoginLock(configDir, { signal: stop.signal }, task);
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    await expect(waiting).rejects.toBe(stop.signal.reason);
    const stopped = AbortSignal.abort();
    await expect(withLoginLock(configDir, { signal: stopped }, task)).rejects.toBe(stopped.reason);
  });
});

describe('currentAccessToken', () => {
  it('returns the saved token while it is fresh', async () => {
    const login = await logIn();
    const current = await currentAccessToken({ configDir, fetch: globalThis.fetch });
    expect(current.accessToken).toBe(login.accessToken);
    expect(fake.tokenRequests.refresh_token).toBeUndefined();
  });

  it('refreshes a token with less than a minute left, so it lasts through the request', async () => {
    const login = await logIn();
    await saveLogin(configDir, { ...login, accessTokenExpiresAt: Date.now() + 30_000 });
    const current = await currentAccessToken({ configDir, fetch: globalThis.fetch });
    expect(fake.tokenRequests.refresh_token).toBe(1);
    expect(current.accessToken).not.toBe(login.accessToken);
  });

  it('keeps a token with more than a minute left', async () => {
    const login = await logIn();
    await saveLogin(configDir, { ...login, accessTokenExpiresAt: Date.now() + 120_000 });
    const current = await currentAccessToken({ configDir, fetch: globalThis.fetch });
    expect(fake.tokenRequests.refresh_token).toBeUndefined();
    expect(current.accessToken).toBe(login.accessToken);
  });

  it('refreshes an expired token once, even when many commands ask at the same time', async () => {
    const login = await logIn();
    await saveLogin(configDir, { ...login, accessTokenExpiresAt: Date.now() - 1 });

    const results = await Promise.all(
      Array.from({ length: 5 }, () => currentAccessToken({ configDir, fetch: globalThis.fetch })),
    );

    expect(fake.tokenRequests.refresh_token).toBe(1);
    expect(new Set(results.map(result => result.accessToken)).size).toBe(1);
    expect((await loadLogin(configDir))?.refreshToken).not.toBe(login.refreshToken);
  });

  it('uses the token another command got after the same 401 instead of refreshing again', async () => {
    const login = await logIn();
    const rejected = login.accessToken;
    const first = await currentAccessToken({
      configDir,
      fetch: globalThis.fetch,
      force: true,
      rejectedToken: rejected,
    });
    const second = await currentAccessToken({
      configDir,
      fetch: globalThis.fetch,
      force: true,
      rejectedToken: rejected,
    });
    expect(fake.tokenRequests.refresh_token).toBe(1);
    expect(second.accessToken).toBe(first.accessToken);
    expect(second.accessToken).not.toBe(rejected);
  });

  it('keeps the time you logged in, since a login lasts 30 days from then', async () => {
    const login = await logIn();
    const signedInAt = Date.now() - 24 * 60 * 60_000;
    await saveLogin(configDir, { ...login, signedInAt, accessTokenExpiresAt: Date.now() - 1 });
    const refreshed = await currentAccessToken({ configDir, fetch: globalThis.fetch });
    expect(fake.tokenRequests.refresh_token).toBe(1);
    expect(refreshed.signedInAt).toBe(signedInAt);
    expect((await loadLogin(configDir))?.signedInAt).toBe(signedInAt);
  });

  it.each([
    ['lists no orgs', { orgs: [] }, ['o-a-na1', 'o-b-na1'], 'ana@example.com'],
    ['is not a JWT', 'opaque' as const, ['o-a-na1', 'o-b-na1'], 'ana@example.com'],
    [
      'has a subject that is not an email',
      { subject: 'user-1' },
      ['o-a-na1', 'o-b-na1'],
      'ana@example.com',
    ],
    ['lists fewer orgs', { orgs: ['o-a-na1'] }, ['o-a-na1'], 'ana@example.com'],
  ])(
    'keeps the new tokens when the refreshed token %s, and what it lacks from the saved login',
    async (_case, refreshAccess, orgs, email) => {
      await fake.close();
      fake = await startFakeFullstory({ orgs: ['o-a-na1', 'o-b-na1'], refreshAccess });
      const login = await logIn();
      await saveLogin(configDir, { ...login, accessTokenExpiresAt: Date.now() - 1 });
      const refreshed = await currentAccessToken({ configDir, fetch: globalThis.fetch });
      expect(refreshed).toMatchObject({ orgs, email });
      const saved = await loadLogin(configDir);
      expect(saved).toMatchObject({ orgs, email, accessToken: refreshed.accessToken });
      // The server used up the old refresh token, so only the new one can refresh again.
      expect(saved?.refreshToken).not.toBe(login.refreshToken);
      await currentAccessToken({ configDir, fetch: globalThis.fetch, force: true });
      expect(fake.tokenRequests.refresh_token).toBe(2);
    },
  );

  it('keeps the refresh token when the refresh answer has no new one', async () => {
    await fake.close();
    fake = await startFakeFullstory({ withoutRefreshToken: ['refresh_token'] });
    const login = await logIn();
    await saveLogin(configDir, { ...login, accessTokenExpiresAt: Date.now() - 1 });
    const refreshed = await currentAccessToken({ configDir, fetch: globalThis.fetch });
    expect(fake.tokenRequests.refresh_token).toBe(1);
    expect(refreshed.accessToken).not.toBe(login.accessToken);
    expect((await loadLogin(configDir))?.refreshToken).toBe(login.refreshToken);
    const again = await currentAccessToken({ configDir, fetch: globalThis.fetch, force: true });
    expect(fake.tokenRequests.refresh_token).toBe(2);
    expect(again.accessToken).not.toBe(refreshed.accessToken);
  });

  it('exit 3 when an expired login has no refresh token', async () => {
    const login = await logIn();
    await saveLogin(configDir, {
      ...login,
      accessTokenExpiresAt: Date.now() - 1,
      refreshToken: undefined,
    });
    const attempt = currentAccessToken({ configDir, fetch: globalThis.fetch });
    await expect(attempt).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      message: 'Your login expired.',
      hint: 'Run fullstory login.',
    });
    expect(fake.tokenRequests.refresh_token).toBeUndefined();
  });

  it('asks for a new login when the server ended it', async () => {
    const login = await logIn();
    await saveLogin(configDir, {
      ...login,
      accessTokenExpiresAt: Date.now() - 1,
      refreshToken: 'unknown',
    });
    const attempt = currentAccessToken({ configDir, fetch: globalThis.fetch });
    await expect(attempt).rejects.toBeInstanceOf(FullstoryError);
    await expect(attempt).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      hint: 'Run fullstory login.',
    });
  });

  it('exit 5 with a hint when another command holds the lock too long', async () => {
    const login = await logIn();
    await saveLogin(configDir, { ...login, accessTokenExpiresAt: Date.now() - 1 });
    writeFileSync(join(configDir, 'credentials.lock'), `${process.pid} ${hostname()} other`);
    const attempt = currentAccessToken({ configDir, fetch: globalThis.fetch, lockTimeoutMs: 50 });
    await expect(attempt).rejects.toBeInstanceOf(FullstoryError);
    await expect(attempt).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      hint: 'Try again in a few seconds.',
    });
  });

  it('exit 1 with a hint when the config dir is read-only and the lock cannot be made', async () => {
    const login = await logIn();
    await saveLogin(configDir, { ...login, accessTokenExpiresAt: Date.now() - 1 });
    chmodSync(configDir, 0o500);
    try {
      const attempt = currentAccessToken({ configDir, fetch: globalThis.fetch });
      await expect(attempt).rejects.toBeInstanceOf(FullstoryError);
      await expect(attempt).rejects.toMatchObject({
        exitCode: ExitCode.Unexpected,
        message: `Couldn't update the login in ${configDir} (EACCES).`,
        hint: `Check that ${configDir} is writable.`,
      });
    } finally {
      chmodSync(configDir, 0o700);
    }
  });

  it('asks for a new login when a refresh answer has no access token, since the old one is used up', async () => {
    const login = await logIn();
    await saveLogin(configDir, { ...login, accessTokenExpiresAt: Date.now() - 1 });
    const emptyRefresh: typeof fetch = async (input, init) => {
      if (String(init?.body).includes('grant_type=refresh_token')) {
        await fetch(input, init);
        return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return fetch(input, init);
    };
    await expect(currentAccessToken({ configDir, fetch: emptyRefresh })).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      message: "Fullstory's answer had no access token.",
      hint: 'Run fullstory login.',
    });
  });

  it('exit 1 with a hint when the refresh works but saving it fails', async () => {
    const login = await logIn();
    await saveLogin(configDir, { ...login, accessTokenExpiresAt: Date.now() - 1 });
    // The dir turns read-only after the lock is taken, right when the refresh goes out.
    const readOnlyDirThenFetch: typeof fetch = async (input, init) => {
      if (String(init?.body).includes('grant_type=refresh_token')) chmodSync(configDir, 0o500);
      return fetch(input, init);
    };
    try {
      const attempt = currentAccessToken({ configDir, fetch: readOnlyDirThenFetch });
      await expect(attempt).rejects.toBeInstanceOf(FullstoryError);
      await expect(attempt).rejects.toMatchObject({
        exitCode: ExitCode.Unexpected,
        // The failed save, not the lock that couldn't be removed after it, and no temp file name.
        message: `Couldn't save the refreshed login in ${configDir} (EACCES).`,
        hint: `The old login no longer works. Make ${configDir} writable, then run fullstory login.`,
      });
      expect(fake.tokenRequests.refresh_token).toBe(1);
    } finally {
      chmodSync(configDir, 0o700);
    }
    // The read-only dir kept this process's lock. A next command, a new process, frees a dead
    // holder's lock at once, so drop it here.
    rmSync(join(configDir, 'credentials.lock'), { force: true });
    // The server used up the old refresh token, so the hint is right: only a new login works.
    await expect(
      currentAccessToken({ configDir, fetch: globalThis.fetch, force: true }),
    ).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
    });
  });

  it('says to log in again if a refresh keeps failing after its answer was cut off', async () => {
    const login = await logIn();
    await saveLogin(configDir, { ...login, accessTokenExpiresAt: Date.now() - 1 });
    // The server used up the refresh token, then the answer broke off mid-body.
    const cutOff: typeof fetch = async (input, init) => {
      if (!String(init?.body).includes('grant_type=refresh_token')) return fetch(input, init);
      await fetch(input, init);
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"access'));
          controller.error(new Error('socket hang up'));
        },
      });
      return new Response(body, { status: 200 });
    };
    await expect(currentAccessToken({ configDir, fetch: cutOff })).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      hint: 'Check your network connection and try again. If it keeps failing, run fullstory login.',
    });
  });

  it.each([
    [401, 'invalid_client'],
    [400, 'invalid_request'],
  ])('says to log in again when a refresh is refused with %i %s', async (status, code) => {
    const login = await logIn();
    await saveLogin(configDir, { ...login, accessTokenExpiresAt: Date.now() - 1 });
    const refused: typeof fetch = async (input, init) => {
      if (!String(init?.body).includes('grant_type=refresh_token')) return fetch(input, init);
      return Response.json({ error: code }, { status });
    };
    await expect(currentAccessToken({ configDir, fetch: refused })).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      status,
      message: expect.stringContaining(code),
      hint: 'Run fullstory login.',
    });
  });

  it('exit 3 when the login file is damaged while waiting for the lock', async () => {
    const login = await logIn();
    await saveLogin(configDir, { ...login, accessTokenExpiresAt: Date.now() - 1 });
    const lockPath = join(configDir, 'credentials.lock');
    writeFileSync(lockPath, `${process.pid} ${hostname()} other`);
    const attempt = currentAccessToken({ configDir, fetch: globalThis.fetch });
    setTimeout(() => {
      writeFileSync(join(configDir, 'credentials.json'), '{');
      rmSync(lockPath);
    }, 20);
    await expect(attempt).rejects.toBeInstanceOf(FullstoryError);
    await expect(attempt).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      hint: 'Run fullstory login.',
    });
  });

  it('exit 3 with a damaged login file', async () => {
    writeFileSync(join(configDir, 'credentials.json'), '{');
    await expect(currentAccessToken({ configDir, fetch: globalThis.fetch })).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      hint: 'Run fullstory login.',
    });
  });

  it('says how to log in when there is no login', async () => {
    await expect(currentAccessToken({ configDir, fetch: globalThis.fetch })).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      message: 'Not logged in.',
      hint: 'Run fullstory login, or set FULLSTORY_API_KEY.',
    });
  });
});
