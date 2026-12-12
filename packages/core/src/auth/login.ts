import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { ExitCode } from '../exit-codes.ts';
import { type FetchLike, FullstoryError } from '../http.ts';
import type { Region } from '../region.ts';
import { withLock } from './lock.ts';
import { loadLogin, type SavedLogin, saveLogin } from './login-store.ts';
import { startLoopbackListener } from './loopback.ts';
import {
  authorizeUrl,
  discoverAuthServer,
  exchangeCode,
  refreshTokens,
  registerClient,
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
  openBrowser: ((url: string) => boolean) | undefined;
  timeoutMs?: number;
  now?: () => number;
}

/**
 * The same login an MCP client runs: authorization code with PKCE (S256), a loopback redirect
 * and a client registered for this install.
 */
export async function browserLogin(options: BrowserLoginOptions): Promise<SavedLogin> {
  const now = options.now ?? Date.now;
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
    return toSavedLogin(tokens, {
      apiUrl: options.apiUrl,
      region: options.region,
      authServer,
      clientId,
      signedInAt: now(),
      now: now(),
    });
  } finally {
    listener.close();
  }
}

function toSavedLogin(
  tokens: TokenSet,
  base: Pick<SavedLogin, 'apiUrl' | 'region' | 'authServer' | 'clientId' | 'signedInAt'> & {
    now: number;
  },
): SavedLogin {
  const claims = parseAccessToken(tokens.accessToken);
  const [firstOrg, ...otherOrgs] = claims?.orgs ?? [];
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
    email: claims?.email,
    orgs: [firstOrg, ...otherOrgs],
  };
}

function accessTokenExpiry(tokens: TokenSet, claimExpiry: number | undefined, now: number): number {
  if (tokens.expiresIn !== undefined) return now + tokens.expiresIn * 1000;
  return claimExpiry ?? now + defaultAccessTokenLifetimeMs;
}

export function needsRefresh(login: SavedLogin, now: number): boolean {
  return login.accessTokenExpiresAt - refreshMarginMs <= now;
}

/**
 * Returns a current access token for the saved login, refreshing it when needed. The refresh
 * runs under a lock and re-reads the file first: if another process already refreshed, its
 * token is used. Reusing a refresh token would make the server end the login.
 */
export async function currentAccessToken(options: {
  configDir: string;
  fetch: FetchLike;
  /** Refresh even if the saved token looks current, for example after a 401. */
  force?: boolean;
  now?: () => number;
}): Promise<SavedLogin> {
  const now = options.now ?? Date.now;
  const saved = await loadLogin(options.configDir);
  if (!saved) throw notLoggedIn();
  if (!options.force && !needsRefresh(saved, now())) return saved;
  const staleToken = saved.accessToken;

  return withLock(join(options.configDir, 'credentials.lock'), async () => {
    const latest = await loadLogin(options.configDir);
    if (!latest) throw notLoggedIn();
    const refreshedByAnotherProcess = latest.accessToken !== staleToken;
    if (refreshedByAnotherProcess && !needsRefresh(latest, now())) return latest;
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
    });
    const refreshed = toSavedLogin(
      { ...tokens, refreshToken: tokens.refreshToken ?? latest.refreshToken },
      { ...latest, now: now() },
    );
    await saveLogin(options.configDir, refreshed);
    return refreshed;
  });
}

export function notLoggedIn(): FullstoryError {
  return new FullstoryError('Not logged in.', {
    exitCode: ExitCode.Auth,
    hint: 'Run fullstory login, or set FULLSTORY_API_KEY.',
  });
}
