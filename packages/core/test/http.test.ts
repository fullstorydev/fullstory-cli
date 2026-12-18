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

  it.each([
    ['cannot be reached', new TypeError('fetch failed'), "Can't reach the server."],
    [
      'does not answer in time',
      new DOMException('The operation timed out.', 'TimeoutError'),
      "The server didn't answer in 15s.",
    ],
  ])(
    'exit 5 for a URL with no host it can name when the server %s',
    async (_case, error, message) => {
      await expect(send(failing(error), 'not a url', { timeoutMs: 15_000 })).rejects.toMatchObject({
        exitCode: ExitCode.Retryable,
        message,
      });
    },
  );
});

describe('send with a signal of its own', () => {
  const waitingForAbort: FetchLike = async (_url, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    });

  it("stops when the caller's signal does, and passes its reason through", async () => {
    const stop = new AbortController();
    const reason = new Error('stopped with Ctrl-C');
    const request = send(waitingForAbort, 'https://api.example.test/x', {
      timeoutMs: 15_000,
      signal: stop.signal,
    });
    stop.abort(reason);
    await expect(request).rejects.toBe(reason);
  });

  it('still times out', async () => {
    await expect(
      send(waitingForAbort, 'https://api.example.test/x', {
        timeoutMs: 20,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      message: "api.example.test didn't answer in 0.02s.",
    });
  });
});

describe('readJson', () => {
  it('reads JSON, and gives undefined for an empty or non-JSON body', async () => {
    expect(await readJson(new Response('{"a":1}'))).toEqual({ a: 1 });
    expect(await readJson(new Response(''))).toBeUndefined();
    expect(await readJson(new Response('<html>'))).toBeUndefined();
  });

  it('keeps 64-bit integers exact', async () => {
    expect(await readJson(new Response('{"id":1234567890123456789}'))).toEqual({
      id: '1234567890123456789',
    });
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

  it("passes through the reason of the caller's signal that stopped the read", async () => {
    const stop = new AbortController();
    const reason = new Error('stopped with Ctrl-C');
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"a":'));
        stop.signal.addEventListener('abort', () => controller.error(stop.signal.reason));
      },
    });
    const reading = readJson(new Response(body), stop.signal);
    stop.abort(reason);
    await expect(reading).rejects.toBe(reason);
  });
});
