import { describe, expect, it } from 'vitest';
import {
  authorizeUrl,
  discoverAuthServer,
  refreshTokens,
  registerClient,
} from '../src/auth/oauth.ts';
import { ExitCode } from '../src/exit-codes.ts';
import type { FetchLike } from '../src/http.ts';

const apiUrl = 'https://api.example.test';

function answering(status: number, body: unknown, headers: Record<string, string> = {}): FetchLike {
  return async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', ...headers },
    });
}

const described = {
  resource: `${apiUrl}/mcp/fullstory`,
  authorization_servers: ['https://auth.example.test'],
  scopes_supported: ['metrics:read'],
};

describe('discoverAuthServer', () => {
  it('reads the auth server, resource and scopes', async () => {
    await expect(discoverAuthServer(answering(200, described), apiUrl)).resolves.toEqual({
      authServer: 'https://auth.example.test',
      resource: `${apiUrl}/mcp/fullstory`,
      scopes: ['metrics:read'],
    });
  });

  it('trims what discovery describes: the auth server, the resource and the scopes', async () => {
    const body = {
      resource: ` ${apiUrl}/mcp/fullstory `,
      authorization_servers: ['  ', ' https://auth.example.test/ '],
      scopes_supported: [' metrics:read ', '  '],
    };
    await expect(discoverAuthServer(answering(200, body), apiUrl)).resolves.toEqual({
      authServer: 'https://auth.example.test',
      resource: `${apiUrl}/mcp/fullstory`,
      scopes: ['metrics:read'],
    });
  });

  it('takes the first auth server that is text', async () => {
    const body = {
      ...described,
      authorization_servers: [42, null, '', 'https://auth.example.test/'],
    };
    await expect(discoverAuthServer(answering(200, body), apiUrl)).resolves.toMatchObject({
      authServer: 'https://auth.example.test',
    });
  });

  it.each([
    ['no scopes', { ...described, scopes_supported: undefined }, []],
    ['scopes that are not a list', { ...described, scopes_supported: 'a b' }, []],
    [
      'scopes mixed with other values',
      { ...described, scopes_supported: ['a', 1, null, '', 'b'] },
      ['a', 'b'],
    ],
  ])('keeps only scopes that are text, with %s', async (_case, body, scopes) => {
    await expect(discoverAuthServer(answering(200, body), apiUrl)).resolves.toMatchObject({
      scopes,
    });
  });

  it('exit 2 when the API has no login to describe, as with a wrong FULLSTORY_API_URL', async () => {
    await expect(
      discoverAuthServer(answering(404, { message: 'not found' }), apiUrl),
    ).rejects.toMatchObject({ exitCode: ExitCode.Usage, hint: 'Check FULLSTORY_API_URL.' });
  });

  it.each([
    ['FULLSTORY_API_URL', apiUrl, 'Check FULLSTORY_API_URL and your network connection.'],
    [
      "Fullstory's own API",
      'https://api.fullstory.com',
      'Check your network connection and try again.',
    ],
  ])('exit 5 when %s cannot be reached', async (_case, url, hint) => {
    const unreachable: FetchLike = async () => {
      throw new TypeError('fetch failed');
    };
    await expect(discoverAuthServer(unreachable, url)).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      hint,
    });
  });

  it('uses Retry-After for the wait when the API is busy', async () => {
    const busy = answering(429, {}, { 'Retry-After': '20' });
    await expect(discoverAuthServer(busy, apiUrl)).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      hint: 'Try again in 20 seconds.',
    });
  });

  it.each([408, 503])('exit 5 when the API answers %i', async status => {
    await expect(discoverAuthServer(answering(status, {}), apiUrl)).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
    });
  });

  it.each([
    ['no resource', { ...described, resource: undefined }],
    ['no auth server', { ...described, authorization_servers: [] }],
    ['an auth server that is not a string', { ...described, authorization_servers: [42] }],
    ['no list of auth servers', { ...described, authorization_servers: undefined }],
    [
      'auth servers that are not a list',
      { ...described, authorization_servers: 'https://auth.example.test' },
    ],
  ])('exit 1 for an answer with %s', async (_case, body) => {
    await expect(discoverAuthServer(answering(200, body), apiUrl)).rejects.toMatchObject({
      exitCode: ExitCode.Unexpected,
      message: "api.example.test didn't describe how to log in.",
      hint: 'Check FULLSTORY_API_URL, or try again later.',
    });
  });

  it('refuses an auth server that does not use https', async () => {
    const body = { ...described, authorization_servers: ['http://auth.example.test'] };
    await expect(discoverAuthServer(answering(200, body), apiUrl)).rejects.toMatchObject({
      exitCode: ExitCode.Unexpected,
      hint: 'Check FULLSTORY_API_URL.',
    });
  });

  describe('with a Fullstory API URL, not FULLSTORY_API_URL', () => {
    const fullstoryApi = 'https://api.eu1.fullstory.com';
    const fromFullstory = { ...described, resource: `${fullstoryApi}/mcp/fullstory` };
    it.each([
      ['no login to describe', answering(404, {})],
      ['an answer it cannot use', answering(200, { ...fromFullstory, resource: undefined })],
      [
        'a login it cannot trust',
        answering(200, { ...fromFullstory, authorization_servers: ['http://auth.example.test'] }),
      ],
    ])('exit 1, not sending the person to FULLSTORY_API_URL, for %s', async (_case, answer) => {
      await expect(discoverAuthServer(answer, fullstoryApi)).rejects.toMatchObject({
        exitCode: ExitCode.Unexpected,
        hint: 'Try again later.',
      });
    });
  });

  it('refuses a description of another resource', async () => {
    const body = { ...described, resource: 'https://elsewhere.example.test/mcp/fullstory' };
    await expect(discoverAuthServer(answering(200, body), apiUrl)).rejects.toMatchObject({
      exitCode: ExitCode.Unexpected,
      hint: 'Check FULLSTORY_API_URL.',
    });
  });

  it('accepts an http auth server on this machine, for local testing', async () => {
    const local = 'http://127.0.0.1:4000';
    const body = {
      resource: `${local}/mcp/fullstory`,
      authorization_servers: [`${local}/`],
    };
    await expect(discoverAuthServer(answering(200, body), local)).resolves.toMatchObject({
      authServer: local,
    });
  });
});

describe('registerClient', () => {
  const register = (fetchImpl: FetchLike) =>
    registerClient(fetchImpl, 'https://auth.example.test', 'http://127.0.0.1:4000/callback');

  it('exit 1 when Fullstory refuses to register the CLI, with the error code', async () => {
    await expect(register(answering(400, { error: 'invalid_redirect_uri' }))).rejects.toMatchObject(
      {
        exitCode: ExitCode.Unexpected,
        message: 'Fullstory refused to register the CLI. (invalid_redirect_uri)',
      },
    );
  });

  it.each([
    ['without a client ID', {}],
    ['with an empty client ID', { client_id: '' }],
    ['with a blank client ID', { client_id: '  ' }],
    ['with a client ID that is not text', { client_id: 42 }],
  ])('exit 1 for an answer %s', async (_case, body) => {
    await expect(register(answering(201, body))).rejects.toMatchObject({
      exitCode: ExitCode.Unexpected,
      message: 'Fullstory refused to register the CLI.',
    });
  });

  it('exit 5 with a hint when the login server is busy', async () => {
    await expect(register(answering(429, {}))).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      message: 'The Fullstory login server is busy.',
      hint: 'Try again in a minute.',
    });
  });
});

describe('token requests', () => {
  const refresh = { authServer: 'https://auth.example.test', clientId: 'c', refreshToken: 'r' };

  it.each([
    ['no access token', {}],
    ['an empty access token', { access_token: '' }],
    ['a blank access token', { access_token: '  ' }],
    ['an access token that is not text', { access_token: 42 }],
  ])('exit 1 for a 200 answer with %s', async (_case, body) => {
    await expect(refreshTokens(answering(200, body), refresh)).rejects.toMatchObject({
      exitCode: ExitCode.Unexpected,
      status: 200,
      message: "Fullstory's answer had no access token.",
    });
  });

  it.each([
    ['too big for a number', '1e999'],
    ['not a number', '"600"'],
  ])('keeps no expiry when expires_in is %s', async (_case, expiresIn) => {
    const answer: FetchLike = async () =>
      new Response(`{"access_token": "a", "expires_in": ${expiresIn}}`, {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    expect((await refreshTokens(answer, refresh)).expiresIn).toBeUndefined();
  });

  it.each([
    ['empty', ''],
    ['blank', '  '],
    ['not text', 42],
  ])('keeps no refresh token when the answer has one that is %s', async (_case, refreshToken) => {
    const answer = answering(200, { access_token: 'a', refresh_token: refreshToken });
    expect((await refreshTokens(answer, refresh)).refreshToken).toBeUndefined();
  });

  it.each([
    [503, 'The Fullstory login server had a problem.'],
    [429, 'The Fullstory login server is busy.'],
    [408, 'The Fullstory login server had a problem.'],
  ])('exit 5 for a %i, saying the server is at fault', async (status, message) => {
    await expect(refreshTokens(answering(status, {}), refresh)).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      message,
      hint: 'Try again in a minute.',
    });
  });

  it.each([
    [400, { error: 'invalid_grant', error_description: '' }, 'Your login expired or was ended.'],
    [
      401,
      { error: 'invalid_client', error_description: '' },
      'Fullstory refused the login. (invalid_client)',
    ],
    [401, { error: '', error_description: '' }, 'Fullstory refused the login.'],
    [401, { error: 42 }, 'Fullstory refused the login.'],
    [401, { error: '  ', error_description: '  ' }, 'Fullstory refused the login.'],
    [
      400,
      { error: ' invalid_grant ', error_description: '  ' },
      'Your login expired or was ended.',
    ],
    [
      401,
      { error: 'invalid_client', error_description: ' bad client ' },
      'Fullstory refused the login. bad client',
    ],
  ])('ignores empty or odd error text (%i %j)', async (status, body, message) => {
    await expect(refreshTokens(answering(status, body), refresh)).rejects.toMatchObject({
      message,
    });
  });

  it('says only that the login expired for invalid_grant, and the code for other refusals', async () => {
    await expect(
      refreshTokens(answering(400, { error: 'invalid_grant' }), refresh),
    ).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      message: 'Your login expired or was ended.',
    });
    await expect(
      refreshTokens(answering(401, { error: 'invalid_client' }), refresh),
    ).rejects.toMatchObject({ message: 'Fullstory refused the login. (invalid_client)' });
  });

  it.each([
    ['1', 'Try again in 1 second.'],
    ['1.4', 'Try again in 2 seconds.'],
    ['30', 'Try again in 30 seconds.'],
    ['59', 'Try again in 59 seconds.'],
    ['60', 'Try again in 1 minute.'],
    ['61', 'Try again in 2 minutes.'],
    ['90', 'Try again in 2 minutes.'],
    ['120', 'Try again in 2 minutes.'],
    ['soon', 'Try again in a minute.'],
    ['0', 'Try again in a minute.'],
    ['-5', 'Try again in a minute.'],
  ])('uses Retry-After %s for the wait in the hint', async (retryAfter, hint) => {
    const busy = answering(429, {}, { 'Retry-After': retryAfter });
    await expect(refreshTokens(busy, refresh)).rejects.toMatchObject({ hint });
  });
});

describe('authorizeUrl', () => {
  const inputs = {
    authServer: 'https://auth.example.test',
    clientId: 'client',
    redirectUri: 'http://127.0.0.1:9/callback',
    state: 'state',
    codeChallenge: 'challenge',
    resource: `${apiUrl}/mcp/fullstory`,
  };

  it('asks for the scopes the API listed', () => {
    const url = new URL(authorizeUrl({ ...inputs, scopes: ['a', 'b'] }));
    expect(url.searchParams.get('scope')).toBe('a b');
  });

  it('leaves out scope when the API listed none', () => {
    const url = new URL(authorizeUrl({ ...inputs, scopes: [] }));
    expect(url.searchParams.has('scope')).toBe(false);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  });
});
