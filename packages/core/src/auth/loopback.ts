import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ExitCode } from '../exit-codes.ts';
import { FullstoryError, textOf } from '../http.ts';
import { terminalSafeJson } from '../output.ts';

const controlCharacter = /[\p{Cc}\p{Zl}\p{Zp}]/u;

export interface LoopbackListener {
  /** `http://127.0.0.1:<port>/callback`. The auth server accepts any port on the loopback address. */
  redirectUri: string;
  /** Resolves with the authorization code once the browser comes back. */
  waitForCode(timeoutMs: number): Promise<string>;
  close(): void;
}

const callbackPath = '/callback';

function page(title: string, body: string): string {
  return `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font-family:system-ui;margin:4rem auto;max-width:32rem"><h2>${title}</h2><p>${body}</p></body>`;
}

/**
 * Listens on 127.0.0.1 for the browser to come back from the consent page (RFC 8252).
 * Only a request with our `state` counts. If it has an `iss`, even a blank one, that must be the
 * issuer we expect.
 */
export async function startLoopbackListener(options: {
  state: string;
  issuer: string;
}): Promise<LoopbackListener> {
  let settle: ((result: { code: string } | { error: FullstoryError }) => void) | undefined;
  const result = new Promise<{ code: string } | { error: FullstoryError }>(resolve => {
    settle = resolve;
  });

  const server = createServer((request, response) => {
    // Any local process can call this port. A request URL that doesn't parse is not ours.
    const url = URL.parse(request.url ?? '/', 'http://127.0.0.1');
    if (!url) {
      response.writeHead(400).end();
      return;
    }
    if (url.pathname !== callbackPath || url.searchParams.get('state') !== options.state) {
      response.writeHead(404).end();
      return;
    }
    const issuer = url.searchParams.get('iss');
    // A present iss must match, even a blank one: only a missing iss is let through.
    if (issuer !== null && issuer.replace(/\/+$/, '') !== options.issuer) {
      const named = textOf(issuer);
      // Quoted when it has stray spaces or control characters, so it never reads as the server
      // the CLI expected.
      const plain = named === issuer && !controlCharacter.test(issuer);
      const shown = plain ? issuer : terminalSafeJson(JSON.stringify(issuer));
      const why = named
        ? 'The response came from an unexpected server.'
        : "The response didn't say which server sent it.";
      response.writeHead(400, { 'Content-Type': 'text/html' });
      response.end(
        page('Login failed', `${why} You can close this tab and go back to the terminal.`),
      );
      settle?.({
        error: new FullstoryError(
          named
            ? `The login response came from ${shown}, not Fullstory.`
            : "The login response didn't say which server sent it.",
          { exitCode: ExitCode.Auth, hint: 'Run fullstory login to try again.' },
        ),
      });
      return;
    }

    const error = textOf(url.searchParams.get('error'));
    // A blank code is no code. A real one is opaque, so it goes back as sent.
    const sentCode = url.searchParams.get('code');
    const code = textOf(sentCode) ? sentCode : null;
    if (error || !code) {
      const description = textOf(url.searchParams.get('error_description'));
      const denied = error === 'access_denied';
      // As for token errors: the description says what went wrong, else the error code does.
      const detail = description ? ` ${description}` : ` (${error})`;
      const message = denied
        ? 'Login canceled.'
        : error
          ? `Login failed.${detail}`
          : "The login server didn't send back a login code.";
      response.writeHead(400, { 'Content-Type': 'text/html' });
      response.end(
        page(
          denied ? 'Login canceled' : 'Login failed',
          'You can close this tab and go back to the terminal.',
        ),
      );
      settle?.({
        error: new FullstoryError(message, {
          exitCode: ExitCode.Auth,
          hint: 'Run fullstory login to try again.',
        }),
      });
      return;
    }

    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end(
      page(
        'Back to the terminal',
        'You can close this tab. The terminal shows when the login is done.',
      ),
    );
    settle?.({ code });
  });

  const port = await new Promise<number>((resolve, reject) => {
    // A sandbox, as some agents run in, may refuse to listen at all.
    server.once('error', error =>
      reject(
        new FullstoryError(
          `Can't listen on 127.0.0.1 for the browser to come back: ${error.message}`,
          {
            exitCode: ExitCode.Unexpected,
            hint: 'Allow local connections, or set FULLSTORY_API_KEY instead.',
            cause: error,
          },
        ),
      ),
    );
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });

  return {
    redirectUri: `http://127.0.0.1:${port}${callbackPath}`,
    async waitForCode(timeoutMs) {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<{ error: FullstoryError }>(resolve => {
        timer = setTimeout(
          () =>
            resolve({
              error: new FullstoryError(
                `No login in the browser after ${Math.round(timeoutMs / 60_000)} minutes.`,
                {
                  exitCode: ExitCode.Auth,
                  hint: 'Run fullstory login again, or use FULLSTORY_API_KEY.',
                },
              ),
            }),
          timeoutMs,
        );
      });
      const outcome = await Promise.race([result, timeout]).finally(() => clearTimeout(timer));
      if ('error' in outcome) throw outcome.error;
      return outcome.code;
    },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
