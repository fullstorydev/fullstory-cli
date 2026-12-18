import { request, Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type LoopbackListener, startLoopbackListener } from '../src/auth/loopback.ts';
import { ExitCode } from '../src/exit-codes.ts';

const issuer = 'https://auth.example.test';
let listener: LoopbackListener | undefined;
afterEach(() => {
  listener?.close();
  listener = undefined;
  vi.restoreAllMocks();
});

async function listen(): Promise<LoopbackListener> {
  listener = await startLoopbackListener({ state: 'the-state', issuer });
  return listener;
}

function callback(server: LoopbackListener, params: Record<string, string>, path = '/callback') {
  const url = new URL(server.redirectUri);
  url.pathname = path;
  url.search = new URLSearchParams(params).toString();
  return fetch(url);
}

describe('startLoopbackListener', () => {
  it('ignores a request with another state or path, and waits for the real one', async () => {
    const server = await listen();
    const code = server.waitForCode(5_000);
    expect((await callback(server, { state: 'forged', code: 'evil' })).status).toBe(404);
    expect((await callback(server, { state: 'the-state', code: 'evil' }, '/other')).status).toBe(
      404,
    );
    const done = await callback(server, { state: 'the-state', code: 'good', iss: `${issuer}/` });
    expect(done.status).toBe(200);
    // The CLI still has to finish the login, so the page doesn't claim it worked.
    expect(await done.text()).toContain('Back to the terminal');
    await expect(code).resolves.toBe('good');
  });

  it('answers a malformed request with 400 and keeps waiting', async () => {
    const server = await listen();
    const code = server.waitForCode(5_000);
    const { port } = new URL(server.redirectUri);
    const status = await new Promise<number | undefined>((resolve, reject) => {
      request({ host: '127.0.0.1', port, path: '//' }, response => {
        response.resume();
        resolve(response.statusCode);
      })
        .on('error', reject)
        .end();
    });
    expect(status).toBe(400);
    expect((await callback(server, { state: 'the-state', code: 'good' })).status).toBe(200);
    await expect(code).resolves.toBe('good');
  });

  it('explains a sandbox that blocks local connections', async () => {
    vi.spyOn(Server.prototype, 'listen').mockImplementation(function (this: Server) {
      process.nextTick(() =>
        this.emit('error', Object.assign(new Error('listen EPERM'), { code: 'EPERM' })),
      );
      return this;
    });
    await expect(startLoopbackListener({ state: 's', issuer })).rejects.toMatchObject({
      exitCode: ExitCode.Unexpected,
      message: "Can't listen on 127.0.0.1 for the browser to come back: listen EPERM",
      hint: 'Allow local connections, or set FULLSTORY_API_KEY instead.',
    });
  });

  it('fails when the response names another issuer', async () => {
    const server = await listen();
    const code = server.waitForCode(5_000);
    const failure = expect(code).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      message: 'The login response came from https://evil.example.test, not Fullstory.',
      hint: 'Run fullstory login to try again.',
    });
    const response = await callback(server, {
      state: 'the-state',
      code: 'c',
      iss: 'https://evil.example.test',
    });
    expect(response.status).toBe(400);
    const page = await response.text();
    expect(page).toContain('<title>Login failed</title>');
    expect(page).toContain('The response came from an unexpected server.');
    expect(page).toContain('You can close this tab and go back to the terminal.');
    await failure;
  });

  it('quotes an issuer with stray spaces, so it never reads as the expected one', async () => {
    const server = await listen();
    const failure = expect(server.waitForCode(5_000)).rejects.toMatchObject({
      message: `The login response came from " ${issuer}", not Fullstory.`,
    });
    const response = await callback(server, { state: 'the-state', code: 'c', iss: ` ${issuer}` });
    expect(response.status).toBe(400);
    await failure;
  });

  it.each([
    [` ${issuer}\u009f`, `" ${issuer}\\u009f"`],
    [`${issuer}\u009f`, `"${issuer}\\u009f"`],
    [`${issuer}\u001b[2J`, `"${issuer}\\u001b[2J"`],
    [`${issuer}\u2028x`, `"${issuer}\\u2028x"`],
    [`${issuer}\u007f`, `"${issuer}\\u007f"`],
    [`${issuer}\u200b`, `"${issuer}\\u200b"`],
    [`${issuer}\u202e`, `"${issuer}\\u202e"`],
    [`${issuer}\u00ad`, `"${issuer}\\u00ad"`],
    [`${issuer}\u034f`, `"${issuer}\\u034f"`],
    [`${issuer}\u3164`, `"${issuer}\\u3164"`],
    ['https://\u0430uth.example.test', String.raw`"https://\u0430uth.example.test"`],
  ])(
    'quotes an issuer with anything but printable ASCII (%j), with escapes',
    async (iss, quoted) => {
      const server = await listen();
      const failure = expect(server.waitForCode(5_000)).rejects.toMatchObject({
        message: `The login response came from ${quoted}, not Fullstory.`,
      });
      const response = await callback(server, { state: 'the-state', code: 'c', iss });
      expect(response.status).toBe(400);
      await failure;
    },
  );

  it.each([' ', ''])('fails when the response names a blank issuer (%j)', async iss => {
    const server = await listen();
    const failure = expect(server.waitForCode(5_000)).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      message: "The login response didn't say which server sent it.",
    });
    const response = await callback(server, { state: 'the-state', code: 'c', iss });
    expect(response.status).toBe(400);
    const page = await response.text();
    expect(page).toContain("The response didn't say which server sent it.");
    expect(page).toContain('You can close this tab and go back to the terminal.');
    await failure;
  });

  it.each([
    [{ error: 'access_denied' }, 'Login canceled.', 'Login canceled'],
    [{ error: 'server_error', error_description: 'boom' }, 'Login failed. boom', 'Login failed'],
    [{}, "The login server didn't send back a login code.", 'Login failed'],
    [{ code: '  ' }, "The login server didn't send back a login code.", 'Login failed'],
    [{ error: ' access_denied ' }, 'Login canceled.', 'Login canceled'],
    [
      { error: '  ', error_description: '  ' },
      "The login server didn't send back a login code.",
      'Login failed',
    ],
    [
      { error: 'server_error', error_description: '  ' },
      'Login failed. (server_error)',
      'Login failed',
    ],
    [
      { error: ' server_error ', error_description: ' boom ' },
      'Login failed. boom',
      'Login failed',
    ],
  ])('fails with an auth error for %j', async (params, message, title) => {
    const server = await listen();
    const failure = expect(server.waitForCode(5_000)).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      message,
      hint: 'Run fullstory login to try again.',
    });
    const response = await callback(server, { state: 'the-state', ...params });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain(`<title>${title}</title>`);
    await failure;
  });
});
