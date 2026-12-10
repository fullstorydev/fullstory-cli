import type { FetchLike } from '@fullstory/cli-core';
import type { SetupAccount } from './options.ts';

/**
 * Polls `GET /subtext/install/first-event` until the org's first captured session shows up.
 * The route answers `{ received: boolean, first_event_time?: string }` and takes the same
 * credential as every other CLI call.
 */

export type FirstEventResult =
  | { status: 'received'; firstEventTime?: string }
  | { status: 'timeout' }
  | { status: 'aborted' }
  /** We can't check from here (auth rejected, route missing, network down). Not a capture
   * failure, so callers fall back to "check the app". */
  | { status: 'unavailable'; reason: string };

export interface PollOptions {
  signal?: AbortSignal;
  intervalMs?: number;
  timeoutMs?: number;
  /** Called after each poll that came back "still waiting". */
  onTick?: (elapsedMs: number) => void;
  fetch?: FetchLike;
}

export const defaultPollIntervalMs = 3_000;
export const defaultPollTimeoutMs = 10 * 60_000;
// A blip shouldn't end the wait, but a dead network shouldn't spin forever either.
const maxConsecutiveErrors = 5;

export async function pollFirstEvent(
  account: Pick<SetupAccount, 'hosts' | 'requestHeaders'>,
  options: PollOptions = {},
): Promise<FirstEventResult> {
  const {
    signal,
    intervalMs = defaultPollIntervalMs,
    timeoutMs = defaultPollTimeoutMs,
    onTick,
    fetch: fetchImpl = globalThis.fetch,
  } = options;
  const url = account.hosts.firstEvent;
  const started = Date.now();
  let errors = 0;
  let lastError = '';

  while (!signal?.aborted) {
    const attemptSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(10_000)])
      : AbortSignal.timeout(10_000);
    try {
      const response = await fetchImpl(url, {
        headers: { ...(await account.requestHeaders()), Accept: 'application/json' },
        signal: attemptSignal,
      });
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        return { status: 'unavailable', reason: `HTTP ${response.status}` };
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = (await response.json()) as {
        received?: boolean;
        first_event_time?: string | null;
      };
      errors = 0;
      if (body.received) {
        return body.first_event_time
          ? { status: 'received', firstEventTime: body.first_event_time }
          : { status: 'received' };
      }
    } catch (error) {
      if (signal?.aborted) break;
      errors += 1;
      lastError = error instanceof Error ? error.message : String(error);
      if (errors >= maxConsecutiveErrors) return { status: 'unavailable', reason: lastError };
    }

    const elapsed = Date.now() - started;
    if (elapsed >= timeoutMs) return { status: 'timeout' };
    onTick?.(elapsed);
    if (!(await sleep(intervalMs, signal))) break;
  }
  return { status: 'aborted' };
}

/** Resolves false if aborted mid-sleep. */
function sleep(milliseconds: number, signal: AbortSignal | undefined): Promise<boolean> {
  return new Promise(resolve => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, milliseconds);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
