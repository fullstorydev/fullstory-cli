import type { Credential } from '../credential.ts';
import { EnvVar } from '../env.ts';
import { ExitCode } from '../exit-codes.ts';
import { exitCodeForStatus, type FetchLike, FullstoryError, retryHint, textOf } from '../http.ts';
import type { OrgContext } from '../org-command.ts';

/** What a transport needs from the command: where to send requests and how to sign them. */
export type Connection = Pick<OrgContext, 'apiUrl' | 'credential' | 'org' | 'requestHeaders'>;

export interface TransportOptions {
  fetch: FetchLike;
}

export interface CallOptions {
  /**
   * Defaults to 60 seconds, per request. Builders that run a model take longer. The first MCP call
   * also gives each of its handshake requests this timeout.
   */
  timeoutMs?: number;
}

export const defaultTimeoutMs = 60_000;

/**
 * Thrown when a backend doesn't offer a capability at all, for example a REST route that isn't
 * deployed yet. Nothing ran, so another backend can safely take over.
 */
export class BackendUnavailableError extends FullstoryError {
  override name = 'BackendUnavailableError';
  /** What to report when no other backend takes over. Defaults to this error. */
  readonly withoutFallback: FullstoryError;

  constructor(
    message: string,
    options: ConstructorParameters<typeof FullstoryError>[1] & { withoutFallback?: FullstoryError },
  ) {
    const { withoutFallback, ...rest } = options;
    super(message, rest);
    this.withoutFallback = withoutFallback ?? this;
  }
}

/**
 * Sends a request with fresh headers. After a 401 with a login, it refreshes the login and sends
 * once more. An API key can't be refreshed, so its 401 comes back as is.
 */
export async function sendWithRefresh(
  connection: Connection,
  send: (headers: Record<string, string>) => Promise<Response>,
): Promise<Response> {
  const headers = await connection.requestHeaders();
  const response = await send(headers);
  if (response.status !== 401 || connection.credential.kind !== 'login') return response;
  await response.body?.cancel();
  return send(await connection.requestHeaders({ refresh: true, refused: headers }));
}

/** A reply that arrived whole but isn't the JSON the CLI expects. */
export function unreadableReply(): FullstoryError {
  return new FullstoryError('Fullstory sent a reply the CLI could not read.', {
    exitCode: ExitCode.Retryable,
    hint: 'Try again in a minute. If it keeps happening, update the CLI.',
  });
}

/** A plain JSON object: not null, not a list. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The parsed JSON, or undefined when the text isn't JSON. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const maxDetailLength = 200;

/**
 * The server's reason in an HTTP error body. From a JSON object: `message`, then `error` or
 * `error.message`, kept whole. From a JSON string, or a body that isn't JSON: the text, cut short,
 * since a proxy may answer with a whole page. Any other JSON gives no reason.
 */
export function errorDetailOf(text: string): string | undefined {
  const parsed = parseJson(text);
  if (typeof parsed === 'object' && parsed !== null) {
    const { message, error, description } = parsed as {
      message?: unknown;
      error?: unknown;
      description?: unknown;
    };
    const nested =
      typeof error === 'object' && error !== null
        ? (error as { message?: unknown }).message
        : error;
    const reason = textOf(message) ?? textOf(nested);
    const details = textOf(description);
    // v3 routes list every problem in `description`, one per line.
    return reason && details ? `${reason}:\n${details}` : reason;
  }
  if (parsed !== undefined && typeof parsed !== 'string') return undefined;
  const detail = textOf(parsed ?? text);
  return detail && detail.length > maxDetailLength
    ? `${detail.slice(0, maxDetailLength)}...`
    : detail;
}

export interface HttpFailure {
  /** What failed, worded to follow "access to": `the Fullstory MCP server`, `GET /v3beta/x`. */
  what: string;
  /** Picks the hint for a 401. */
  credential: Credential['kind'];
  /** The server's own reason, when it sent one. */
  detail?: string | undefined;
  /** Replaces the exit code for any status but 401, 403 and 429. */
  exitCode?: ExitCode;
  /** The parsed JSON body, kept on the error. */
  body?: unknown;
}

/** Turns an HTTP failure into an error that says who acts next. */
export function httpFailure(response: Response, failure: HttpFailure): FullstoryError {
  const { what, detail } = failure;
  const status = response.status;
  const suffix = detail ? ` ${detail}` : '';
  if (status === 401) {
    return new FullstoryError(`Fullstory didn't accept your credentials.${suffix}`, {
      exitCode: ExitCode.Auth,
      status,
      hint: failure.credential === 'login' ? 'Run fullstory login.' : `Check ${EnvVar.ApiKey}.`,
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
    return new FullstoryError(`Too many requests to ${what}.${suffix}`, {
      exitCode: ExitCode.Retryable,
      status,
      hint: retryHint(response, 'Try again in a minute.'),
    });
  }
  const exitCode = failure.exitCode ?? exitCodeForStatus(status);
  return new FullstoryError(`${capitalized(what)} failed with HTTP ${status}.${suffix}`, {
    exitCode,
    status,
    ...(failure.body !== undefined && { body: failure.body }),
    ...(exitCode === ExitCode.Retryable && { hint: 'Try again in a minute.' }),
  });
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
