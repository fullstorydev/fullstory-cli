import { ExitCode } from '../exit-codes.ts';
import { type FetchLike, FullstoryError, readJson, send } from '../http.ts';

// The CLI logs in the same way an MCP client does, against the same authorization server.
// The MCP resource is the one the server describes today. Its scopes cover every CLI command.
const protectedResourcePath = '/mcp/fullstory';
const timeoutMs = 15_000;

export const clientName = 'Fullstory CLI';

export interface AuthServerInfo {
  authServer: string;
  /** RFC 8707 resource indicator sent with the authorization and token requests. */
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
  const url = `${apiUrl}/.well-known/oauth-protected-resource${protectedResourcePath}`;
  const response = await send(fetchImpl, url, { timeoutMs });
  const body = (await readJson(response)) as
    | { resource?: unknown; authorization_servers?: unknown; scopes_supported?: unknown }
    | undefined;
  const authServer = Array.isArray(body?.authorization_servers)
    ? body.authorization_servers.find(server => typeof server === 'string')
    : undefined;
  if (!response.ok || typeof body?.resource !== 'string' || !authServer) {
    throw new FullstoryError(`${new URL(apiUrl).host} didn't describe how to log in.`, {
      exitCode: response.ok ? ExitCode.Unexpected : ExitCode.Retryable,
      status: response.status,
      hint: 'Check FULLSTORY_API_URL, or try again later.',
    });
  }
  const scopes = Array.isArray(body.scopes_supported)
    ? body.scopes_supported.filter((scope): scope is string => typeof scope === 'string')
    : [];
  return { authServer: authServer.replace(/\/+$/, ''), resource: body.resource, scopes };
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
  if (!response.ok || typeof body?.client_id !== 'string') {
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

/** Each refresh token works once. The server returns a new one with every refresh. */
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

/** Ends the login on the server. Access tokens are short-lived and can't be revoked. */
export async function revokeRefreshToken(
  fetchImpl: FetchLike,
  inputs: { authServer: string; clientId: string; refreshToken: string },
): Promise<void> {
  const response = await send(fetchImpl, `${inputs.authServer}/oauth/revoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      token: inputs.refreshToken,
      token_type_hint: 'refresh_token',
      client_id: inputs.clientId,
    }),
    timeoutMs,
  });
  if (!response.ok) {
    throw oauthFailure("Fullstory didn't end the login.", response, await readJson(response));
  }
}

async function tokenRequest(
  fetchImpl: FetchLike,
  authServer: string,
  form: Record<string, string>,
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
  if (!response.ok || typeof body?.access_token !== 'string') {
    throw oauthFailure('Fullstory refused the login.', response, body);
  }
  return {
    accessToken: body.access_token,
    refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : undefined,
    expiresIn: typeof body.expires_in === 'number' ? body.expires_in : undefined,
  };
}

/** `invalid_grant` means the login expired or was ended: a person must log in again. */
function oauthFailure(message: string, response: Response, body: unknown): FullstoryError {
  const { error, error_description: description } = (body ?? {}) as {
    error?: unknown;
    error_description?: unknown;
  };
  const detail = typeof description === 'string' && description ? ` ${description}` : '';
  if (error === 'invalid_grant') {
    return new FullstoryError(`Your login expired or was ended.${detail}`, {
      exitCode: ExitCode.Auth,
      status: response.status,
      hint: 'Run fullstory login.',
    });
  }
  const retryable = response.status === 429 || response.status >= 500;
  return new FullstoryError(`${message}${detail}`, {
    exitCode: retryable ? ExitCode.Retryable : ExitCode.Unexpected,
    status: response.status,
    ...(retryable && { hint: 'Try again in a minute.' }),
  });
}
