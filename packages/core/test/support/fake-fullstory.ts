import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeOptions {
  orgs?: string[];
  /** Grant types whose token answer leaves out refresh_token, as an auth server may. */
  withoutRefreshToken?: ('authorization_code' | 'refresh_token')[];
  /** Holds each revoke answer this long, like a server that stalls. */
  revokeDelayMs?: number;
}

export interface FakeFullstory {
  url: string;
  /** Requests the token endpoint saw, by grant type. */
  tokenRequests: Record<string, number>;
  revoked: string[];
  /** The User-Agent of each request, by path. */
  userAgents: Record<string, string[]>;
  close(): Promise<void>;
}

export function fakeAccessToken(orgs: string[], email: string, expiresInSeconds = 600): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub: email,
      exp: Math.floor(Date.now() / 1000) + expiresInSeconds,
      orgs: Object.fromEntries(orgs.map(org => [org, { scopes: 'metrics:read' }])),
      jti: randomUUID(),
    }),
  ).toString('base64url');
  return `na1.oauth!${header}.${payload}.signature`;
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
}

/** A stand-in for Fullstory's login (resource discovery and the auth server), on 127.0.0.1. */
export async function startFakeFullstory(options: FakeOptions = {}): Promise<FakeFullstory> {
  const orgs = options.orgs ?? ['o-1-na1'];
  const email = 'ana@example.com';
  const clientIds = new Set<string>();
  // What each code was issued for. The exchange must match it, as a real auth server checks.
  const codes = new Map<
    string,
    { challenge: string; clientId: string; redirectUri: string; resource: string }
  >();
  // Refresh tokens rotate. A reused one ends the whole login, as the real auth server does.
  const liveRefreshTokens = new Set<string>();
  const usedRefreshTokens = new Set<string>();
  const state: Omit<FakeFullstory, 'url' | 'close'> = {
    tokenRequests: {},
    revoked: [],
    userAgents: {},
  };
  let base = '';

  const issueTokens = (grant: 'authorization_code' | 'refresh_token') => {
    const tokens = {
      access_token: fakeAccessToken(orgs, email),
      token_type: 'Bearer',
      expires_in: 600,
    };
    if (options.withoutRefreshToken?.includes(grant)) return tokens;
    const refreshToken = randomUUID();
    liveRefreshTokens.add(refreshToken);
    return { ...tokens, refresh_token: refreshToken };
  };

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', base);
    const text = await readBody(request);
    const agents = state.userAgents[url.pathname] ?? [];
    agents.push(request.headers['user-agent'] ?? '');
    state.userAgents[url.pathname] = agents;

    if (url.pathname === '/.well-known/oauth-protected-resource/mcp/fullstory') {
      return json(response, 200, {
        resource: `${base}/mcp/fullstory`,
        authorization_servers: [base],
        scopes_supported: ['metrics:read', 'sessions:read'],
      });
    }
    if (url.pathname === '/oauth/register' && request.method === 'POST') {
      const clientId = `client-${randomUUID()}`;
      clientIds.add(clientId);
      return json(response, 201, { client_id: clientId });
    }
    if (url.pathname === '/oauth/authorize') {
      const query = url.searchParams;
      const redirectUri = query.get('redirect_uri') ?? '';
      const redirect = new URL(redirectUri);
      const issued = {
        challenge: query.get('code_challenge') ?? '',
        clientId: query.get('client_id') ?? '',
        redirectUri,
        resource: query.get('resource') ?? '',
      };
      const valid =
        query.get('response_type') === 'code' &&
        query.get('code_challenge_method') === 'S256' &&
        issued.challenge !== '' &&
        clientIds.has(issued.clientId) &&
        issued.resource === `${base}/mcp/fullstory`;
      const code = randomUUID();
      if (valid) codes.set(code, issued);
      redirect.search = new URLSearchParams({
        ...(valid ? { code } : { error: 'invalid_request' }),
        state: query.get('state') ?? '',
        iss: base,
      }).toString();
      response.writeHead(302, { Location: redirect.toString() });
      return response.end();
    }
    if (url.pathname === '/oauth/token' && request.method === 'POST') {
      const form = new URLSearchParams(text);
      const grant = form.get('grant_type') ?? '';
      state.tokenRequests[grant] = (state.tokenRequests[grant] ?? 0) + 1;
      if (grant === 'authorization_code') {
        const code = form.get('code') ?? '';
        const issued = codes.get(code);
        codes.delete(code);
        const challenge = createHash('sha256')
          .update(form.get('code_verifier') ?? '')
          .digest('base64url');
        const matches =
          issued &&
          challenge === issued.challenge &&
          form.get('client_id') === issued.clientId &&
          form.get('redirect_uri') === issued.redirectUri &&
          form.get('resource') === issued.resource;
        if (!matches) return json(response, 400, { error: 'invalid_grant' });
        return json(response, 200, issueTokens('authorization_code'));
      }
      if (grant === 'refresh_token') {
        const token = form.get('refresh_token') ?? '';
        if (usedRefreshTokens.has(token)) {
          liveRefreshTokens.clear();
          return json(response, 400, { error: 'invalid_grant', error_description: 'replayed' });
        }
        if (!liveRefreshTokens.has(token)) return json(response, 400, { error: 'invalid_grant' });
        // A server that sends no new refresh token keeps the old one working.
        if (!options.withoutRefreshToken?.includes('refresh_token')) {
          liveRefreshTokens.delete(token);
          usedRefreshTokens.add(token);
        }
        return json(response, 200, issueTokens('refresh_token'));
      }
      return json(response, 400, { error: 'unsupported_grant_type' });
    }
    if (url.pathname === '/oauth/revoke' && request.method === 'POST') {
      const token = new URLSearchParams(text).get('token') ?? '';
      liveRefreshTokens.delete(token);
      state.revoked.push(token);
      if (options.revokeDelayMs) {
        await new Promise(resolve => setTimeout(resolve, options.revokeDelayMs));
      }
      response.writeHead(200);
      return response.end();
    }
    json(response, 404, { message: 'not found' });
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    ...state,
    url: base,
    close: () =>
      new Promise(resolve => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
