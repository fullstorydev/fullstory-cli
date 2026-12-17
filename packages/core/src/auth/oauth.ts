import { EnvVar } from '../env.ts';
import { ExitCode } from '../exit-codes.ts';
import {
  type FetchLike,
  FullstoryError,
  readJson,
  retryAfterSeconds,
  send,
  textOf,
} from '../http.ts';
import { isFullstoryApiUrl, isSafeApiUrl } from '../region.ts';

// The CLI logs in the same way an MCP client does, against the same authorization server.
// The MCP resource is the one the server describes today. Its scopes cover every CLI command.
const protectedResourcePath = '/mcp/fullstory';
const timeoutMs = 15_000;

const clientName = 'Fullstory CLI';

export interface AuthServerInfo {
  authServer: string;
  /** RFC 8707 resource indicator, sent with the authorization request and the code exchange. */
  resource: string;
  scopes: string[];
}

export interface TokenSet {
  accessToken: string;
  refreshToken: string | undefined;
  /** Seconds, as the server sent it. */
  expiresIn: number | undefined;
}

/** Finds the authorization server from the API, as an MCP client does (RFC 9728). */
export async function discoverAuthServer(
  fetchImpl: FetchLike,
  apiUrl: string,
): Promise<AuthServerInfo> {
  const host = new URL(apiUrl).host;
  // Only a FULLSTORY_API_URL the person set is worth checking. Fullstory's own API can only be retried.
  const fromFullstory = isFullstoryApiUrl(apiUrl);
  const check = (otherwise: string) =>
    fromFullstory ? 'Try again later.' : `Check ${EnvVar.ApiUrl}${otherwise}`;
  const url = `${apiUrl}/.well-known/oauth-protected-resource${protectedResourcePath}`;
  const response = await send(fetchImpl, url, { timeoutMs }).catch((error: unknown) => {
    // A FULLSTORY_API_URL that can't be reached may just be wrong, so retrying alone won't help.
    if (fromFullstory || !(error instanceof FullstoryError)) throw error;
    throw new FullstoryError(error.message, {
      exitCode: error.exitCode,
      hint: `Check ${EnvVar.ApiUrl} and your network connection.`,
      cause: error.cause,
    });
  });
  if (!response.ok) {
    const serverTrouble = response.status >= 500 || [408, 429].includes(response.status);
    throw new FullstoryError(`${host} didn't describe how to log in.`, {
      // A 4xx from FULLSTORY_API_URL is a usage error. From Fullstory's own API, it isn't the person's.
      exitCode: serverTrouble
        ? ExitCode.Retryable
        : fromFullstory
          ? ExitCode.Unexpected
          : ExitCode.Usage,
      status: response.status,
      hint: serverTrouble ? retryHint(response, 'Try again later.') : check('.'),
    });
  }
  const body = (await readJson(response)) as
    | { resource?: unknown; authorization_servers?: unknown; scopes_supported?: unknown }
    | undefined;
  // Trimmed: the URL parser ignores outer spaces, but requests built from these values don't.
  const authServer = Array.isArray(body?.authorization_servers)
    ? body.authorization_servers.map(textOf).find(server => server !== undefined)
    : undefined;
  const resource = textOf(body?.resource);
  if (!resource || !authServer) {
    throw new FullstoryError(`${host} didn't describe how to log in.`, {
      exitCode: ExitCode.Unexpected,
      status: response.status,
      hint: check(', or try again later.'),
    });
  }
  // RFC 9728 says to ignore a description of another resource. The auth server gets the tokens,
  // so it must use https; http is allowed only on localhost, for testing.
  if (!sameUrl(resource, `${apiUrl}${protectedResourcePath}`) || !isSafeApiUrl(authServer)) {
    throw new FullstoryError(`${host} described a login the CLI can't trust.`, {
      exitCode: ExitCode.Unexpected,
      hint: check('.'),
    });
  }
  const scopes = Array.isArray(body?.scopes_supported)
    ? body.scopes_supported.map(textOf).filter(scope => scope !== undefined)
    : [];
  return { authServer: authServer.replace(/\/+$/, ''), resource, scopes };
}

function sameUrl(left: string, right: string): boolean {
  try {
    return new URL(left).href === new URL(right).href;
  } catch {
    return false;
  }
}

/** Registers this install as a public client: no secret, PKCE only (RFC 7591). */
export async function registerClient(
  fetchImpl: FetchLike,
  authServer: string,
  redirectUri: string,
): Promise<string> {
  const response = await send(fetchImpl, `${authServer}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: clientName,
      client_uri: 'https://github.com/fullstorydev/fullstory-cli',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
    timeoutMs,
  });
  const body = (await readJson(response)) as { client_id?: unknown } | undefined;
  // A client ID is opaque, so it is kept as sent, but a blank one is none.
  if (!response.ok || typeof body?.client_id !== 'string' || !textOf(body.client_id)) {
    throw oauthFailure('Fullstory refused to register the CLI.', response, body);
  }
  return body.client_id;
}

export interface AuthorizeUrlInputs {
  authServer: string;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  resource: string;
  scopes: string[];
}

export function authorizeUrl(inputs: AuthorizeUrlInputs): string {
  const url = new URL(`${inputs.authServer}/oauth/authorize`);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: inputs.clientId,
    redirect_uri: inputs.redirectUri,
    state: inputs.state,
    code_challenge: inputs.codeChallenge,
    code_challenge_method: 'S256',
    resource: inputs.resource,
    ...(inputs.scopes.length > 0 && { scope: inputs.scopes.join(' ') }),
  }).toString();
  return url.toString();
}

export interface CodeExchange {
  authServer: string;
  clientId: string;
  code: string;
  redirectUri: string;
  codeVerifier: string;
  resource: string;
}

export async function exchangeCode(fetchImpl: FetchLike, inputs: CodeExchange): Promise<TokenSet> {
  return tokenRequest(fetchImpl, inputs.authServer, {
    grant_type: 'authorization_code',
    code: inputs.code,
    redirect_uri: inputs.redirectUri,
    client_id: inputs.clientId,
    code_verifier: inputs.codeVerifier,
    resource: inputs.resource,
  });
}

/** The server may return a new refresh token. When it doesn't, the saved one is kept. */
export async function refreshTokens(
  fetchImpl: FetchLike,
  inputs: { authServer: string; clientId: string; refreshToken: string },
): Promise<TokenSet> {
  return tokenRequest(fetchImpl, inputs.authServer, {
    grant_type: 'refresh_token',
    refresh_token: inputs.refreshToken,
    client_id: inputs.clientId,
  });
}

// Ending a login is best effort. Don't keep the person waiting on it.
const revokeTimeoutMs = 3_000;

/**
 * Ends the login on the server, waiting up to 3 seconds unless `timeoutMs` says otherwise. Access
 * tokens are short-lived and can't be revoked.
 */
export async function revokeRefreshToken(
  fetchImpl: FetchLike,
  inputs: { authServer: string; clientId: string; refreshToken: string; timeoutMs?: number },
): Promise<void> {
  const response = await send(fetchImpl, `${inputs.authServer}/oauth/revoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      token: inputs.refreshToken,
      token_type_hint: 'refresh_token',
      client_id: inputs.clientId,
    }),
    timeoutMs: inputs.timeoutMs ?? revokeTimeoutMs,
  });
  if (!response.ok) {
    throw oauthFailure("Fullstory didn't end the login.", response, await readJson(response));
  }
}

async function tokenRequest(
  fetchImpl: FetchLike,
  authServer: string,
  form: Record<string, string> & { client_id: string },
): Promise<TokenSet> {
  const response = await send(fetchImpl, `${authServer}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form),
    timeoutMs,
  });
  const body = (await readJson(response)) as
    | { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown }
    | undefined;
  if (!response.ok) throw oauthFailure('Fullstory refused the login.', response, body);
  // Tokens are opaque, so they are kept as sent, but a blank one is none.
  if (typeof body?.access_token !== 'string' || !textOf(body.access_token)) {
    // A new refresh token we can't use is ended, so it can't be used later. One sent back
    // unchanged is the saved login's.
    const refreshToken = body?.refresh_token;
    if (
      typeof refreshToken === 'string' &&
      textOf(refreshToken) &&
      refreshToken !== form.refresh_token
    ) {
      await revokeRefreshToken(fetchImpl, {
        authServer,
        clientId: form.client_id,
        refreshToken,
      }).catch(() => {});
    }
    throw new FullstoryError("Fullstory's answer had no access token.", {
      exitCode: ExitCode.Unexpected,
      status: response.status,
    });
  }
  return {
    accessToken: body.access_token,
    refreshToken:
      typeof body.refresh_token === 'string' && textOf(body.refresh_token)
        ? body.refresh_token
        : undefined,
    // 1e999 in JSON reads as Infinity, which no date holds.
    expiresIn: Number.isFinite(body.expires_in) ? (body.expires_in as number) : undefined,
  };
}

/** `invalid_grant` means the login expired or was ended: a person must log in again. */
function oauthFailure(message: string, response: Response, body: unknown): FullstoryError {
  const { error, error_description: description } = (body ?? {}) as {
    error?: unknown;
    error_description?: unknown;
  };
  const descriptionText = textOf(description);
  const described = descriptionText ? ` ${descriptionText}` : '';
  const errorText = textOf(error);
  if (errorText === 'invalid_grant') {
    return new FullstoryError(`Your login expired or was ended.${described}`, {
      exitCode: ExitCode.Auth,
      status: response.status,
      hint: 'Run fullstory login.',
    });
  }
  // The error code says what went wrong when there is no description.
  const detail = described || (errorText ? ` (${errorText})` : '');
  const retryable = [408, 429].includes(response.status) || response.status >= 500;
  // A busy or failing server didn't refuse anything: say so, so the person retries.
  const said = !retryable
    ? message
    : response.status === 429
      ? 'The Fullstory login server is busy.'
      : 'The Fullstory login server had a problem.';
  return new FullstoryError(`${said}${detail}`, {
    exitCode: retryable ? ExitCode.Retryable : ExitCode.Unexpected,
    status: response.status,
    ...(retryable && { hint: retryHint(response, 'Try again in a minute.') }),
  });
}

/** Says how long to wait, from the server's Retry-After when it sends one. */
function retryHint(response: Response, fallback: string): string {
  const seconds = retryAfterSeconds(response);
  if (seconds === undefined) return fallback;
  if (seconds < 60) {
    const whole = Math.ceil(seconds);
    return `Try again in ${whole} ${whole === 1 ? 'second' : 'seconds'}.`;
  }
  const minutes = Math.ceil(seconds / 60);
  return `Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`;
}
