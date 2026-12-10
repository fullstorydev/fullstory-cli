import { vi } from 'vitest';
import { hostsFor } from '../../src/wizard/hosts.ts';
import type { SetupAccount } from '../../src/wizard/options.ts';

/**
 * A stand-in for @clack/prompts. Spinners and logs are no-ops; prompts are spies a test queues
 * answers onto. isCancel matches clack's contract so Ctrl+C paths can be driven with `cancel$`.
 *
 *   const clack = clackStub();
 *   vi.mock('@clack/prompts', () => clack);
 */
export function clackStub() {
  const cancel$ = Symbol.for('clack:cancel');
  return {
    cancel$,
    isCancel: (value: unknown) => value === cancel$,
    spinner: () => ({ start: vi.fn(), stop: vi.fn(), error: vi.fn(), message: vi.fn() }),
    intro: vi.fn(),
    outro: vi.fn(),
    note: vi.fn(),
    cancel: vi.fn(),
    confirm: vi.fn(),
    select: vi.fn(),
    multiselect: vi.fn(),
    text: vi.fn(),
    log: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      step: vi.fn(),
      success: vi.fn(),
      message: vi.fn(),
    },
  };
}

/** An account on the given API host, with a fixed bearer token. */
export function makeAccount(
  apiUrl = 'https://api.fullstory.com',
  overrides: Partial<SetupAccount> = {},
): SetupAccount {
  return {
    orgId: 'o-1G1-na1',
    email: 'dev@example.com',
    region: apiUrl.includes('.eu1.') ? 'eu1' : 'na1',
    hosts: hostsFor(apiUrl),
    requestHeaders: async () => ({ Authorization: 'Bearer token' }),
    ...overrides,
  };
}

/** A fetch stub that replays queued responses in order and records each call. */
export function fetchStub(responses: Array<Response | Error>) {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const queue = [...responses];
  const fn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    const next = queue.shift();
    if (next === undefined) throw new Error(`unexpected fetch to ${String(input)}`);
    if (next instanceof Error) throw next;
    return next;
  });
  return { fn, calls };
}
