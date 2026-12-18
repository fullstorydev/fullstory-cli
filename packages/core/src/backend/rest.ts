import { ExitCode } from '../exit-codes.ts';
import { readText, send } from '../http.ts';
import {
  BackendUnavailableError,
  type CallOptions,
  type Connection,
  defaultTimeoutMs,
  errorDetailOf,
  httpFailure,
  parseJson,
  sendWithRefresh,
  type TransportOptions,
  unreadableReply,
} from './transport.ts';

/** What a REST adapter can call. Tests pass a stub. */
export interface RestTransport {
  /** The parsed JSON body, or undefined for an empty one (as with 204). */
  request<T = unknown>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    options?: CallOptions,
  ): Promise<T | undefined>;
}

// The route may not be there, so nothing ran: another backend may take over.
const unavailableStatuses = new Set([404, 405, 501]);

/** Calls the Fullstory REST API with the command's credential, and the org for a login. */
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
  ): Promise<T | undefined> {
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
    if (response.ok) {
      // An empty body, as with 204, is a valid answer. Anything else must be JSON.
      if (!text.trim()) return undefined;
      const parsed = parseJson(text);
      if (parsed === undefined) throw unreadableReply();
      return parsed as T;
    }

    const what = `${method} ${path}`;
    const failure = {
      what,
      credential: this.#connection.credential.kind,
      detail: errorDetailOf(text),
      body: parseJson(text),
    };
    if (unavailableStatuses.has(response.status)) {
      throw new BackendUnavailableError(
        `${what} isn't available.${failure.detail ? ` ${failure.detail}` : ''}`,
        {
          exitCode: ExitCode.Unexpected,
          status: response.status,
          // A 404 can also mean the thing asked for doesn't exist. With no backend to take over,
          // report it like any other bad input.
          ...(response.status === 404 && {
            withoutFallback: httpFailure(response, { ...failure, exitCode: ExitCode.InvalidSpec }),
          }),
        },
      );
    }
    throw httpFailure(response, failure);
  }
}
