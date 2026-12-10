import { ExitCode } from '../exit-codes.ts';
import { exitCodeForStatus, type FetchLike, FullstoryError, retryAfterSeconds } from '../http.ts';
import type { OrgContext } from '../org-command.ts';

/** What a transport needs from the command: where to send requests and how to sign them. */
export type Connection = Pick<OrgContext, 'apiUrl' | 'org' | 'requestHeaders'>;

export interface TransportOptions {
  fetch: FetchLike;
}

export interface CallOptions {
  /** Defaults to 60 seconds. Builders that run a model take longer. */
  timeoutMs?: number;
}

export const defaultTimeoutMs = 60_000;

/**
 * Thrown when a backend doesn't offer a capability at all, for example a REST route that isn't
 * deployed yet. Nothing ran, so another backend can safely take over.
 */
export class BackendUnavailableError extends FullstoryError {
  override name = 'BackendUnavailableError';
}

/** Sends a request with fresh headers, and once more with a refreshed login after a 401. */
export async function sendWithRefresh(
  connection: Connection,
  send: (headers: Record<string, string>) => Promise<Response>,
): Promise<Response> {
  const headers = await connection.requestHeaders();
  const response = await send(headers);
  if (response.status !== 401) return response;
  await response.body?.cancel();
  return send(await connection.requestHeaders({ refresh: true, refused: headers }));
}

/** Turns an HTTP failure into an error that says who acts next. */
export function httpFailure(response: Response, what: string, detail?: string): FullstoryError {
  const status = response.status;
  const suffix = detail ? ` ${detail}` : '';
  if (status === 401) {
    return new FullstoryError(`Fullstory didn't accept your credentials.${suffix}`, {
      exitCode: ExitCode.Auth,
      status,
      hint: 'Run fullstory login, or check FULLSTORY_API_KEY.',
    });
  }
  if (status === 403) {
    return new FullstoryError(`You don't have access to ${what}.${suffix}`, {
      exitCode: ExitCode.Auth,
      status,
      hint: 'Ask an admin of the org for access, or use another org.',
    });
  }
  if (status === 429) {
    const wait = retryAfterSeconds(response);
    return new FullstoryError(`Too many requests to ${what}.${suffix}`, {
      exitCode: ExitCode.Retryable,
      status,
      hint: wait ? `Retry in ${wait} seconds.` : 'Retry in a minute.',
    });
  }
  const exitCode = exitCodeForStatus(status);
  return new FullstoryError(`${what} failed with HTTP ${status}.${suffix}`, {
    exitCode,
    status,
    ...(exitCode === ExitCode.Retryable && { hint: 'Retry in a minute.' }),
  });
}
