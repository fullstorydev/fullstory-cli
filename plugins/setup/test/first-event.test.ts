import { describe, expect, it } from 'vitest';
import { pollFirstEvent } from '../src/wizard/first-event.ts';
import { fetchStub, makeAccount } from './support/helpers.ts';

const account = makeAccount();
const fast = { intervalMs: 1, timeoutMs: 1_000 };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('pollFirstEvent', () => {
  it('polls until received and sends the account credential', async () => {
    const { fn, calls } = fetchStub([
      json({ received: false, first_event_time: null }),
      json({ received: true, first_event_time: '2026-11-09T12:00:00Z' }),
    ]);
    const result = await pollFirstEvent(account, { ...fast, fetch: fn });
    expect(result).toEqual({ status: 'received', firstEventTime: '2026-11-09T12:00:00Z' });
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe('https://api.fullstory.com/subtext/install/first-event');
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer token');
  });

  it('gives up immediately on an auth rejection', async () => {
    const { fn } = fetchStub([new Response('', { status: 403 })]);
    expect(await pollFirstEvent(account, { ...fast, fetch: fn })).toEqual({
      status: 'unavailable',
      reason: 'HTTP 403',
    });
  });

  it('rides out transient errors', async () => {
    const { fn } = fetchStub([
      new Error('ECONNRESET'),
      new Response('', { status: 502 }),
      json({ received: true }),
    ]);
    expect((await pollFirstEvent(account, { ...fast, fetch: fn })).status).toBe('received');
  });

  it('reports unavailable after repeated errors', async () => {
    const { fn } = fetchStub(Array.from({ length: 5 }, () => new Error('offline')));
    expect(await pollFirstEvent(account, { ...fast, fetch: fn })).toEqual({
      status: 'unavailable',
      reason: 'offline',
    });
  });

  it('times out while still waiting', async () => {
    const { fn } = fetchStub(Array.from({ length: 50 }, () => json({ received: false })));
    const result = await pollFirstEvent(account, { intervalMs: 5, timeoutMs: 20, fetch: fn });
    expect(result.status).toBe('timeout');
  });

  it('stops when aborted', async () => {
    const controller = new AbortController();
    const { fn } = fetchStub(Array.from({ length: 50 }, () => json({ received: false })));
    const result = await pollFirstEvent(account, {
      intervalMs: 10_000,
      fetch: fn,
      signal: controller.signal,
      onTick: () => controller.abort(),
    });
    expect(result.status).toBe('aborted');
  });
});
