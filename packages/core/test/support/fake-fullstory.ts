import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeOptions {
  orgs?: string[];
  email?: string;
  /** Access token lifetime the token endpoint reports, in seconds. */
  expiresIn?: number;
  /** Answers MCP JSON-RPC requests. Return undefined to answer 404. */
  mcp?: (request: McpRequest, headers: IncomingMessage['headers']) => unknown;
  /** Answers any other route. Return undefined to answer 404. */
  route?: (request: RouteRequest) => { status: number; body?: unknown } | undefined;
}

export interface McpRequest {
  method: string;
  params?: { name?: string; arguments?: Record<string, unknown> } & Record<string, unknown>;
}

export interface RouteRequest {
  method: string;
  path: string;
  headers: IncomingMessage['headers'];
  body: unknown;
}

export interface FakeFullstory {
  url: string;
  /** Requests the token endpoint saw, by grant type. */
  tokenRequests: Record<string, number>;
  revoked: string[];
  /** Headers of every MCP request. */
  mcpHeaders: IncomingMessage['headers'][];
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

/** A stand-in for the Fullstory API, auth server and MCP server, on 127.0.0.1. */
export async function startFakeFullstory(options: FakeOptions = {}): Promise<FakeFullstory> {
  const orgs = options.orgs ?? ['o-1-na1'];
  const email = options.email ?? 'ana@example.com';
  const codes = new Map<string, string>();
  // Refresh tokens rotate. A reused one ends the whole login, as Heimdall does.
  const liveRefreshTokens = new Set<string>();
  const usedRefreshTokens = new Set<string>();
  const state: Omit<FakeFullstory, 'url' | 'close'> = {
    tokenRequests: {},
    revoked: [],
    mcpHeaders: [],
  };
  let base = '';

  const issueTokens = () => {
    const refreshToken = randomUUID();
    liveRefreshTokens.add(refreshToken);
    return {
      access_token: fakeAccessToken(orgs, email, options.expiresIn ?? 600),
      token_type: 'Bearer',
      expires_in: options.expiresIn ?? 600,
      refresh_token: refreshToken,
    };
  };

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', base);
    const text = await readBody(request);

    if (url.pathname === '/.well-known/oauth-protected-resource/mcp/fullstory') {
      return json(response, 200, {
        resource: `${base}/mcp/fullstory`,
        authorization_servers: [base],
        scopes_supported: ['metrics:read', 'sessions:read'],
      });
    }
    if (url.pathname === '/oauth/register' && request.method === 'POST') {
      return json(response, 201, { client_id: `client-${randomUUID()}` });
    }
    if (url.pathname === '/oauth/authorize') {
      const redirect = new URL(url.searchParams.get('redirect_uri') ?? '');
      const code = randomUUID();
      codes.set(code, url.searchParams.get('code_challenge') ?? '');
      redirect.search = new URLSearchParams({
        code,
        state: url.searchParams.get('state') ?? '',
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
        if (!codes.delete(form.get('code') ?? '')) {
          return json(response, 400, { error: 'invalid_grant' });
        }
        return json(response, 200, issueTokens());
      }
      if (grant === 'refresh_token') {
        const token = form.get('refresh_token') ?? '';
        if (usedRefreshTokens.has(token)) {
          liveRefreshTokens.clear();
          return json(response, 400, { error: 'invalid_grant', error_description: 'replayed' });
        }
        if (!liveRefreshTokens.delete(token))
          return json(response, 400, { error: 'invalid_grant' });
        usedRefreshTokens.add(token);
        return json(response, 200, issueTokens());
      }
      return json(response, 400, { error: 'unsupported_grant_type' });
    }
    if (url.pathname === '/oauth/revoke' && request.method === 'POST') {
      const token = new URLSearchParams(text).get('token') ?? '';
      liveRefreshTokens.delete(token);
      state.revoked.push(token);
      response.writeHead(200);
      return response.end();
    }
    if (url.pathname === '/mcp/fullstory' && request.method === 'POST' && options.mcp) {
      state.mcpHeaders.push(request.headers);
      const message = JSON.parse(text) as McpRequest & { id?: number };
      if (message.id === undefined) {
        response.writeHead(202);
        return response.end();
      }
      const result = options.mcp(message, request.headers);
      if (result instanceof FakeHttpError) return json(response, result.status, result.body);
      if (result instanceof RpcError) {
        return json(response, 200, {
          jsonrpc: '2.0',
          id: message.id,
          error: { code: result.code, message: result.message },
        });
      }
      return json(response, 200, { jsonrpc: '2.0', id: message.id, result });
    }

    const routed = options.route?.({
      method: request.method ?? 'GET',
      path: url.pathname,
      headers: request.headers,
      body: text ? JSON.parse(text) : undefined,
    });
    if (routed) return json(response, routed.status, routed.body ?? {});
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

/** Return from an `mcp` handler to answer with an HTTP error instead of JSON-RPC. */
export class FakeHttpError {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, body: unknown = {}) {
    this.status = status;
    this.body = body;
  }
}

/** Return from an `mcp` handler to answer with a JSON-RPC error. */
export class RpcError {
  readonly code: number;
  readonly message: string;
  constructor(code: number, message: string) {
    this.code = code;
    this.message = message;
  }
}
