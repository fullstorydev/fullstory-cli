import { describe, expect, it } from 'vitest';
import { ExitCode } from '../src/exit-codes.ts';
import { type FetchLike, readJson, send } from '../src/http.ts';

describe('send', () => {
  const failing =
    (error: Error): FetchLike =>
    async () => {
      throw error;
    };

  it('exit 5 with a hint when the server does not answer in time', async () => {
    const timedOut = failing(new DOMException('The operation timed out.', 'TimeoutError'));
    await expect(
      send(timedOut, 'https://api.example.test/x', { timeoutMs: 15_000 }),
    ).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      message: "api.example.test didn't answer in 15s.",
      hint: 'Check your network connection and try again.',
    });
  });

  it('exit 5 with a hint when the server cannot be reached', async () => {
    const refused = failing(new TypeError('fetch failed'));
    await expect(
      send(refused, 'https://api.example.test/x', { timeoutMs: 15_000 }),
    ).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      message: "Can't reach api.example.test.",
      hint: 'Check your network connection and try again.',
    });
  });
});

describe('readJson', () => {
  it('reads JSON, and gives undefined for an empty or non-JSON body', async () => {
    expect(await readJson(new Response('{"a":1}'))).toEqual({ a: 1 });
    expect(await readJson(new Response(''))).toBeUndefined();
    expect(await readJson(new Response('<html>'))).toBeUndefined();
  });

  it('exit 5 with a hint when the connection drops while reading the body', async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"a":'));
        controller.error(new TypeError('terminated'));
      },
    });
    const response = new Response(body);
    Object.defineProperty(response, 'url', { value: 'https://auth.example.test/oauth/token' });
    await expect(readJson(response)).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      message: 'auth.example.test stopped answering.',
      hint: 'Check your network connection and try again.',
    });
  });
});
