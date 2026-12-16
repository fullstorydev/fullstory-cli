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

  constructor(
    message: string,
    options: { exitCode: ExitCode; hint?: string; status?: number; cause?: unknown },
  ) {
    super(message, { cause: options.cause });
    this.exitCode = options.exitCode;
    this.hint = options.hint;
    this.status = options.status;
  }
}

/** Wraps fetch so network failures and timeouts become a retryable FullstoryError. */
export async function send(
  fetchImpl: FetchLike,
  url: string | URL,
  init: RequestInit & { timeoutMs: number },
): Promise<Response> {
  const { timeoutMs, ...rest } = init;
  try {
    return await fetchImpl(url, { ...rest, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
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
 * Reads a JSON body, or undefined when the body is empty or not JSON. Throws a retryable
 * FullstoryError when the connection drops while reading.
 */
export async function readJson(response: Response): Promise<unknown> {
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    // The body can stall or the connection drop after the headers arrived.
    throw new FullstoryError(`${hostOf(response.url) ?? 'The server'} stopped answering.`, {
      exitCode: ExitCode.Retryable,
      hint: 'Check your network connection and try again.',
      cause: error,
    });
  }
  if (!text.trim()) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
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

/** Seconds from a Retry-After header, when it has a number. */
export function retryAfterSeconds(response: Response): number | undefined {
  const value = Number(response.headers.get('retry-after'));
  return Number.isFinite(value) && value > 0 ? value : undefined;
}
