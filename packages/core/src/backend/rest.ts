import { ExitCode } from '../exit-codes.ts';
import { readJson, send } from '../http.ts';
import {
  BackendUnavailableError,
  type CallOptions,
  type Connection,
  defaultTimeoutMs,
  httpFailure,
  sendWithRefresh,
  type TransportOptions,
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

    const parsed = await readJson(response);
    if (response.ok) return parsed as T;

    const detail = errorMessageOf(parsed);
    if (unavailableStatuses.has(response.status)) {
      throw new BackendUnavailableError(`${method} ${path} isn't available.`, {
        exitCode: ExitCode.Unexpected,
        status: response.status,
      });
    }
    throw httpFailure(response, `${method} ${path}`, detail);
  }
}

/** Fullstory APIs put the reason in `message`, sometimes under `error`. */
function errorMessageOf(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const { message, error, description } = body as {
    message?: unknown;
    error?: unknown;
    description?: unknown;
  };
  // v3 routes list every problem in `description`, one per line.
  if (typeof message === 'string' && message && typeof description === 'string' && description) {
    return `${message}:\n${description}`;
  }
  if (typeof message === 'string' && message) return message;
  if (typeof error === 'string' && error) return error;
  if (typeof error === 'object' && error !== null) return errorMessageOf(error);
  return undefined;
}
