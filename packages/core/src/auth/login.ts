import { createHash, randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { ExitCode } from '../exit-codes.ts';
import { type FetchLike, FullstoryError } from '../http.ts';
import type { Region } from '../region.ts';
import { type LockOptions, LockTimeoutError, withLock } from './lock.ts';
import {
  checkLockPath,
  LoginStoreError,
  loadLogin,
  loginLockPath,
  loginStoreHint,
  probeLoginDir,
  type SavedLogin,
  saveLogin,
} from './login-store.ts';
import { startLoopbackListener } from './loopback.ts';
import {
  authorizeUrl,
  discoverAuthServer,
  exchangeCode,
  refreshTokens,
  registerClient,
  revokeRefreshToken,
  type TokenSet,
} from './oauth.ts';
import { parseAccessToken } from './token.ts';

const loginTimeoutMs = 5 * 60_000;
// Refresh a bit early so a token doesn't expire between the check and the request.
const refreshMarginMs = 60_000;
const defaultAccessTokenLifetimeMs = 10 * 60_000;

export interface BrowserLoginOptions {
  apiUrl: string;
  region: Region;
  fetch: FetchLike;
  /** Shows the link. Called before the browser opens, so it works when the browser can't. */
  onAuthorizeUrl: (url: string) => void;
  openBrowser: ((url: string) => void) | undefined;
  timeoutMs?: number;
}

/**
 * The same login an MCP client runs: authorization code with PKCE (S256), a loopback redirect
 * and a client registered for this install.
 */
export async function browserLogin(options: BrowserLoginOptions): Promise<SavedLogin> {
  const { authServer, resource, scopes } = await discoverAuthServer(options.fetch, options.apiUrl);

  const state = randomBytes(16).toString('base64url');
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');

  const listener = await startLoopbackListener({ state, issuer: authServer });
  try {
    const clientId = await registerClient(options.fetch, authServer, listener.redirectUri);
    const url = authorizeUrl({
      authServer,
      clientId,
      redirectUri: listener.redirectUri,
      state,
      codeChallenge,
      resource,
      scopes,
    });
    options.onAuthorizeUrl(url);
    options.openBrowser?.(url);

    const code = await listener.waitForCode(options.timeoutMs ?? loginTimeoutMs);
    const tokens = await exchangeCode(options.fetch, {
      authServer,
      clientId,
      code,
      redirectUri: listener.redirectUri,
      codeVerifier,
      resource,
    });
    try {
      const now = Date.now();
      return toSavedLogin(tokens, {
        apiUrl: options.apiUrl,
        region: options.region,
        authServer,
        clientId,
        signedInAt: now,
        now,
      });
    } catch (error) {
      // A login the CLI can't use is ended on the server, so its refresh token can't be used.
      if (tokens.refreshToken) {
        await revokeRefreshToken(options.fetch, {
          authServer,
          clientId,
          refreshToken: tokens.refreshToken,
        }).catch(() => {});
      }
      throw error;
    }
  } finally {
    listener.close();
  }
}

/**
 * `known` is the saved login on a refresh. The server has used up the old refresh token by then,
 * so the new tokens are kept even when the new access token doesn't list the orgs or the email.
 */
function toSavedLogin(
  tokens: TokenSet,
  base: Pick<SavedLogin, 'apiUrl' | 'region' | 'authServer' | 'clientId' | 'signedInAt'> & {
    now: number;
  },
  known?: Pick<SavedLogin, 'orgs' | 'email'>,
): SavedLogin {
  const claims = parseAccessToken(tokens.accessToken);
  const claimed = claims?.orgs ?? [];
  const [firstOrg, ...otherOrgs] = claimed.length > 0 ? claimed : (known?.orgs ?? []);
  if (!firstOrg) {
    throw new FullstoryError('The login has no org.', {
      exitCode: ExitCode.Auth,
      hint: 'Run fullstory login and allow at least one org on the consent page.',
    });
  }
  const { now, ...rest } = base;
  return {
    version: 1,
    ...rest,
    accessToken: tokens.accessToken,
    accessTokenExpiresAt: accessTokenExpiry(tokens, claims?.expiresAt, now),
    refreshToken: tokens.refreshToken,
    email: claims?.email ?? known?.email,
    orgs: [firstOrg, ...otherOrgs],
  };
}

function accessTokenExpiry(tokens: TokenSet, claimExpiry: number | undefined, now: number): number {
  const fromAnswer = tokens.expiresIn === undefined ? undefined : now + tokens.expiresIn * 1000;
  // An expiry too big for a number would be saved as null, and the login refused on the next read.
  if (fromAnswer !== undefined && Number.isFinite(fromAnswer)) return fromAnswer;
  return claimExpiry ?? now + defaultAccessTokenLifetimeMs;
}

function needsRefresh(login: SavedLogin, now: number): boolean {
  return login.accessTokenExpiresAt - refreshMarginMs <= now;
}

/**
 * Returns the saved login with a current access token, refreshing it when needed. The refresh
 * runs under a lock and re-reads the file first: if another process already refreshed, its
 * token is used. Reusing a refresh token would make the server end the login.
 */
export async function currentAccessToken(options: {
  configDir: string;
  fetch: FetchLike;
  /** Refresh even if the saved token looks current, for example after a 401. */
  force?: boolean;
  /** The token the server refused. A newer saved token is used instead of refreshing again. */
  rejectedToken?: string | undefined;
  /** How long to wait for another command that is refreshing. */
  lockTimeoutMs?: number | undefined;
}): Promise<SavedLogin> {
  const saved = await loadLogin(options.configDir).catch(error => {
    throw loginStoreFailure(error, options.configDir);
  });
  if (!saved) throw notLoggedIn();
  if (!options.force && !needsRefresh(saved, Date.now())) return saved;
  const staleToken = options.rejectedToken ?? saved.accessToken;

  return withLoginLock(options.configDir, { timeoutMs: options.lockTimeoutMs }, async () => {
    const latest = await loadLogin(options.configDir);
    if (!latest) throw notLoggedIn();
    const refreshedByAnotherProcess = latest.accessToken !== staleToken;
    if (refreshedByAnotherProcess && !needsRefresh(latest, Date.now())) return latest;
    if (!latest.refreshToken) {
      throw new FullstoryError('Your login expired.', {
        exitCode: ExitCode.Auth,
        hint: 'Run fullstory login.',
      });
    }

    const tokens = await refreshTokens(options.fetch, {
      authServer: latest.authServer,
      clientId: latest.clientId,
      refreshToken: latest.refreshToken,
    }).catch(error => {
      throw refreshFailure(error);
    });
    const refreshed = toSavedLogin(
      { ...tokens, refreshToken: tokens.refreshToken ?? latest.refreshToken },
      { ...latest, now: Date.now() },
      latest,
    );
    await saveLogin(options.configDir, refreshed).catch(error => {
      throw refreshNotSaved(error, options.configDir);
    });
    return refreshed;
  });
}

/**
 * Runs `task` under the lock that guards `credentials.json`. Every change to the file takes it,
 * so a refresh can't bring back a login that logout just removed.
 */
export async function withLoginLock<T>(
  configDir: string,
  options: LockOptions,
  task: () => Promise<T>,
): Promise<T> {
  try {
    // The lock file lives in the config dir, which a first login has yet to create.
    await mkdir(configDir, { recursive: true, mode: 0o700 });
    // A folder there would look like a lock held forever.
    await checkLockPath(configDir);
    return await withLock(loginLockPath(configDir), task, options);
  } catch (error) {
    throw loginStoreFailure(error, configDir);
  }
}

/**
 * Fails when a login can't be saved in `configDir`, so a read-only dir stops a login before the
 * person consents in the browser. It takes no lock, so it never waits on another command.
 */
export async function checkLoginCanBeSaved(configDir: string): Promise<void> {
  try {
    await probeLoginDir(configDir);
  } catch (error) {
    throw loginStoreFailure(error, configDir);
  }
}

function loginStoreFailure(error: unknown, configDir: string): unknown {
  if (error instanceof LockTimeoutError) {
    return new FullstoryError('Another fullstory command is updating the login.', {
      exitCode: ExitCode.Retryable,
      hint: 'Try again in a few seconds.',
      cause: error,
    });
  }
  if (error instanceof LoginStoreError) {
    return new FullstoryError(error.message, {
      exitCode: ExitCode.Auth,
      hint: loginStoreHint(error, 'fullstory'),
      cause: error,
    });
  }
  const code = fileErrorCode(error);
  if (code) {
    return new FullstoryError(`Couldn't update the login in ${configDir} (${code}).`, {
      exitCode: ExitCode.Unexpected,
      hint: `Check that ${configDir} is writable.`,
      cause: error,
    });
  }
  return error;
}

/** The server already used up the old refresh token, so only a new login works after this. */
function refreshNotSaved(error: unknown, configDir: string): unknown {
  const code = fileErrorCode(error);
  if (!code) return error;
  return new FullstoryError(`Couldn't save the refreshed login in ${configDir} (${code}).`, {
    exitCode: ExitCode.Unexpected,
    hint: `The old login no longer works. Make ${configDir} writable, then run fullstory login.`,
    cause: error,
  });
}

/** The code of a file system error, like EACCES for a config dir the CLI can't write to. */
function fileErrorCode(error: unknown): string | undefined {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === 'string' ? code : undefined;
}

/** Says what to do after a failed refresh. */
function refreshFailure(error: unknown): unknown {
  if (!(error instanceof FullstoryError)) return error;
  // The server answered, so it used up the old refresh token, but the answer can't be kept.
  const answered = error.status !== undefined && error.status >= 200 && error.status < 300;
  // A refusal other than invalid_grant, for example a client the server no longer knows, also
  // means the saved login can't recover.
  if (
    answered ||
    (error.exitCode === ExitCode.Unexpected && (error.status === 400 || error.status === 401))
  ) {
    return new FullstoryError(error.message, {
      exitCode: ExitCode.Auth,
      status: error.status,
      hint: 'Run fullstory login.',
      cause: error.cause,
    });
  }
  if (error.exitCode !== ExitCode.Retryable) return error;
  // The server uses up a refresh token as soon as it gets it. If the answer is lost, retrying
  // can't work, so the hint also points to a new login.
  return new FullstoryError(error.message, {
    exitCode: error.exitCode,
    ...(error.status !== undefined && { status: error.status }),
    hint: `${error.hint ?? 'Try again.'} If it keeps failing, run fullstory login.`,
    cause: error.cause,
  });
}

function notLoggedIn(): FullstoryError {
  return new FullstoryError('Not logged in.', {
    exitCode: ExitCode.Auth,
    hint: 'Run fullstory login, or set FULLSTORY_API_KEY.',
  });
}
