import { describe, expect, it } from 'vitest';
import { discoverAuthServer, refreshTokens } from '../src/auth/oauth.ts';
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

  it('exit 2 when the API has no login to describe, as with a wrong FULLSTORY_API_URL', async () => {
    await expect(
      discoverAuthServer(answering(404, { message: 'not found' }), apiUrl),
    ).rejects.toMatchObject({ exitCode: ExitCode.Usage, hint: 'Check FULLSTORY_API_URL.' });
  });

  it('uses Retry-After for the wait when the API is busy', async () => {
    const busy = answering(429, {}, { 'Retry-After': '20' });
    await expect(discoverAuthServer(busy, apiUrl)).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      hint: 'Try again in 20 seconds.',
    });
  });

  it('exit 5 when the API is down', async () => {
    await expect(discoverAuthServer(answering(503, {}), apiUrl)).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
    });
  });

  it('refuses an auth server that does not use https', async () => {
    const body = { ...described, authorization_servers: ['http://auth.example.test'] };
    await expect(discoverAuthServer(answering(200, body), apiUrl)).rejects.toMatchObject({
      exitCode: ExitCode.Unexpected,
      hint: 'Check FULLSTORY_API_URL.',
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

describe('token requests', () => {
  const refresh = { authServer: 'https://auth.example.test', clientId: 'c', refreshToken: 'r' };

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
    ['30', 'Try again in 30 seconds.'],
    ['90', 'Try again in 2 minutes.'],
    ['soon', 'Try again in a minute.'],
  ])('uses Retry-After %s for the wait in the hint', async (retryAfter, hint) => {
    const busy = answering(429, {}, { 'Retry-After': retryAfter });
    await expect(refreshTokens(busy, refresh)).rejects.toMatchObject({ hint });
  });
});
