import { ExitCode } from './exit-codes.ts';

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

/**
 * An error the CLI can explain. The exit code tells the caller who acts next, and the hint
 * says how. Commands turn it into the stable error output.
 */
export class FullstoryError extends Error {
  override name = 'FullstoryError';
  readonly exitCode: ExitCode;
  readonly hint: string | undefined;
  /** HTTP status, when the error came from a response. */
  readonly status: number | undefined;
  /** The parsed JSON body of an HTTP error, so an adapter can word it for its command. */
  readonly body: unknown;

  constructor(
    message: string,
    options: {
      exitCode: ExitCode;
      hint?: string;
      status?: number;
      body?: unknown;
      cause?: unknown;
    },
  ) {
    super(message, { cause: options.cause });
    this.exitCode = options.exitCode;
    this.hint = options.hint;
    this.status = options.status;
    this.body = options.body;
  }
}

/** The exit code for an HTTP status that has no more specific meaning. */
export function exitCodeForStatus(status: number): ExitCode {
  if (status === 401 || status === 403) return ExitCode.Auth;
  if (status === 408 || status === 429 || status >= 500) return ExitCode.Retryable;
  if (status === 400 || status === 422) return ExitCode.InvalidSpec;
  return ExitCode.Unexpected;
}

/** Wraps fetch so network failures and timeouts become a retryable FullstoryError. */
export async function send(
  fetchImpl: FetchLike,
  url: string | URL,
  init: RequestInit & { timeoutMs: number },
): Promise<Response> {
  const { timeoutMs, signal, ...rest } = init;
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    return await fetchImpl(url, {
      ...rest,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (error) {
    // The caller stopped it, as on Ctrl-C. That isn't a network problem, so its reason goes through.
    if (signal?.aborted) throw signal.reason;
    const host = hostOf(String(url));
    const timedOut = (error as Error).name === 'TimeoutError';
    throw new FullstoryError(
      timedOut
        ? `${host ?? 'The server'} didn't answer in ${timeoutMs / 1000}s.`
        : `Can't reach ${host ?? 'the server'}.`,
      {
        exitCode: ExitCode.Retryable,
        hint: 'Check your network connection and try again.',
        cause: error,
      },
    );
  }
}

/**
 * Parses JSON, keeping integers too big for a JS number as strings. Fullstory device and
 * session IDs are 64-bit, and a number would round them to a different ID. Text that isn't JSON
 * gives undefined instead of throwing.
 */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text, (_key, value, context?: { source?: string }) =>
      typeof value === 'number' &&
      !Number.isSafeInteger(value) &&
      context?.source !== undefined &&
      /^-?\d+$/.test(context.source)
        ? context.source
        : value,
    );
  } catch {
    return undefined;
  }
}

/**
 * Reads a JSON body, or undefined when the body is empty or not JSON. Throws a retryable
 * FullstoryError when the connection drops while reading. Pass the `signal` given to `send`, so
 * stopping it while the body arrives throws its reason, as `send` does.
 */
export async function readJson(response: Response, signal?: AbortSignal): Promise<unknown> {
  const text = await readText(response, signal);
  if (!text.trim()) return undefined;
  return parseJson(text);
}

/** Reads a body as text, with the same errors as `readJson`. */
export async function readText(response: Response, signal?: AbortSignal): Promise<string> {
  try {
    return await response.text();
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    // The body can stall or the connection drop after the headers arrived.
    throw new FullstoryError(`${hostOf(response.url) ?? 'The server'} stopped answering.`, {
      exitCode: ExitCode.Retryable,
      hint: 'Check your network connection and try again.',
      cause: error,
    });
  }
}

/** Undefined for a URL that doesn't parse, so an error message never throws. */
function hostOf(url: string): string | undefined {
  try {
    return new URL(url).host;
  } catch {
    return undefined;
  }
}

/** Text from outside the CLI (a server, a file), trimmed, or undefined when missing, blank or not text. */
export function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/** Seconds from a Retry-After header, when it has a number. */
export function retryAfterSeconds(response: Response): number | undefined {
  const value = Number(response.headers.get('retry-after'));
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Says how long to wait, from the server's Retry-After when it sends one. */
export function retryHint(response: Response, fallback: string): string {
  const seconds = retryAfterSeconds(response);
  if (seconds === undefined) return fallback;
  if (seconds < 60) {
    const whole = Math.ceil(seconds);
    return `Try again in ${whole} ${whole === 1 ? 'second' : 'seconds'}.`;
  }
  const minutes = Math.ceil(seconds / 60);
  return `Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`;
}
