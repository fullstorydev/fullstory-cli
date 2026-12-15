import { describe, expect, it } from 'vitest';
import { ExitCode } from '../src/exit-codes.ts';
import { readJson } from '../src/http.ts';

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
