import { ExitCode } from '../exit-codes.ts';
import { readText, send, textOf } from '../http.ts';
import {
  BackendUnavailableError,
  type CallOptions,
  type Connection,
  defaultTimeoutMs,
  httpFailure,
  parseJson,
  sendWithRefresh,
  type TransportOptions,
  unreadableReply,
} from './transport.ts';

/** What a REST adapter can call. Tests pass a stub. */
export interface RestTransport {
  request<T = unknown>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    options?: CallOptions,
  ): Promise<T>;
}

// The route isn't there, so nothing ran: another backend may take over.
const unavailableStatuses = new Set([404, 405, 501]);

/** Calls the Fullstory REST API with the command's credential and org. */
export class RestClient implements RestTransport {
  readonly #connection: Connection;
  readonly #options: TransportOptions;

  constructor(connection: Connection, options: TransportOptions) {
    this.#connection = connection;
    this.#options = options;
  }

  async request<T = unknown>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    options: CallOptions = {},
  ): Promise<T> {
    const url = `${this.#connection.apiUrl}${path}`;
    const response = await sendWithRefresh(this.#connection, headers =>
      send(this.#options.fetch, url, {
        method,
        headers: {
          ...headers,
          Accept: 'application/json',
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        timeoutMs: options.timeoutMs ?? defaultTimeoutMs,
      }),
    );

    const text = await readText(response);
    const parsed = text.trim() ? parseJson(text) : undefined;
    if (response.ok) {
      // An empty body, as with 204, is a valid answer. Anything else must be JSON.
      if (text.trim() && parsed === undefined) throw unreadableReply();
      return parsed as T;
    }

    const what = `${method} ${path}`;
    const detail = errorMessageOf(parsed);
    if (unavailableStatuses.has(response.status)) {
      throw new BackendUnavailableError(`${what} isn't available.${detail ? ` ${detail}` : ''}`, {
        exitCode: ExitCode.Unexpected,
        status: response.status,
      });
    }
    throw httpFailure(response, { what, credential: this.#connection.credential.kind, detail });
  }
}

/** Fullstory APIs put the reason in `message`, sometimes under `error`. */
function errorMessageOf(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const { message, error } = body as { message?: unknown; error?: unknown };
  return (
    textOf(message) ??
    textOf(error) ??
    (typeof error === 'object' && error !== null ? errorMessageOf(error) : undefined)
  );
}
