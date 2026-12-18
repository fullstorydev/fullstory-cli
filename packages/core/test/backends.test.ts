import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { Backends, parseBackendSelection, runsFromRepoCheckout } from '../src/backend/backends.ts';
import { type Capability, defineCapability } from '../src/backend/capability.ts';
import type { McpTransport } from '../src/backend/mcp.ts';
import { RestClient, type RestTransport } from '../src/backend/rest.ts';
import { BackendUnavailableError } from '../src/backend/transport.ts';
import { ExitCode } from '../src/exit-codes.ts';
import { FullstoryError } from '../src/http.ts';
import {
  type FakeFullstory,
  type FakeOptions,
  startFakeFullstory,
} from './support/fake-fullstory.ts';

const transports = {
  mcp: { callTool: async () => ({ structured: {}, text: '' }) } satisfies McpTransport,
  rest: { request: async () => ({}) as never } satisfies RestTransport,
};

function backends(env: Record<string, string> = {}, report?: (message: string) => void) {
  return new Backends({ transports, env, repoCheckout: true, ...(report && { report }) });
}

type Overrides = {
  [K in keyof Capability<string, string>]?: Capability<string, string>[K] | undefined;
};

function capability(overrides: Overrides = {}): Capability<string, string> {
  return {
    id: 'test.echo',
    serves: 'mcp',
    readOnly: true,
    mcp: async input => `mcp:${input}`,
    rest: async input => `rest:${input}`,
    ...overrides,
  } as Capability<string, string>;
}

const unavailable = () =>
  Promise.reject(new BackendUnavailableError('gone', { exitCode: ExitCode.Unexpected }));

describe('parseBackendSelection', () => {
  it('reads a backend for everything and per capability', () => {
    const selection = parseBackendSelection('rest, sessions.list=mcp');
    expect(selection.all).toBe('rest');
    expect(selection.byCapability.get('sessions.list')).toBe('mcp');
  });

  it('is empty when unset', () => {
    expect(parseBackendSelection(undefined)).toEqual({ all: undefined, byCapability: new Map() });
  });

  it.each(['grpc', 'x=grpc', '=rest', 'sessions.list=rest=x'])(
    'rejects %s as a usage error',
    value => {
      expect(() => parseBackendSelection(value)).toThrow(FullstoryError);
      try {
        parseBackendSelection(value);
      } catch (error) {
        expect(error).toMatchObject({
          exitCode: ExitCode.Usage,
          message: `FULLSTORY_BACKEND has an unknown entry: "${value}".`,
          hint: 'Use mcp, rest, or <capability>=mcp|rest, separated by commas.',
        });
      }
    },
  );
});

describe('defineCapability', () => {
  it('requires an adapter for the backend it serves from', () => {
    expect(() => defineCapability(capability({ serves: 'rest', rest: undefined }))).toThrow(
      'has no adapter',
    );
  });
});

describe('Backends', () => {
  it('runs where the capability serves', async () => {
    await expect(backends().run(capability(), 'a')).resolves.toBe('mcp:a');
    await expect(backends().run(capability({ serves: 'rest' }), 'a')).resolves.toBe('rest:a');
  });

  it('falls back to MCP when the REST route is not there', async () => {
    const result = backends().run(capability({ serves: 'rest', rest: unavailable }), 'a');
    await expect(result).resolves.toBe('mcp:a');
  });

  it('keeps the REST error for a capability with no MCP adapter', async () => {
    const restOnly = capability({
      serves: 'rest',
      mcp: undefined,
      rest: () =>
        Promise.reject(
          new BackendUnavailableError("GET /v3beta/x isn't available. no such route", {
            exitCode: ExitCode.Unexpected,
          }),
        ),
    });
    await expect(backends().run(restOnly, 'a')).rejects.toThrow(
      "GET /v3beta/x isn't available. no such route",
    );
  });

  it('never falls back from MCP to REST', async () => {
    let mcpCalls = 0;
    let restCalls = 0;
    const mcp = () => {
      mcpCalls++;
      return unavailable();
    };
    const rest = async () => {
      restCalls++;
      return 'r';
    };
    await expect(backends().run(capability({ mcp, rest }), 'a')).rejects.toBeInstanceOf(
      BackendUnavailableError,
    );
    expect([mcpCalls, restCalls]).toEqual([1, 0]);
  });

  it('does not fall back on other REST errors', async () => {
    const rest = () =>
      Promise.reject(new FullstoryError('bad spec', { exitCode: ExitCode.InvalidSpec }));
    await expect(backends().run(capability({ serves: 'rest', rest }), 'a')).rejects.toThrow(
      'bad spec',
    );
  });

  it('lets FULLSTORY_BACKEND force a backend, without fallback', async () => {
    await expect(backends({ FULLSTORY_BACKEND: 'rest' }).run(capability(), 'a')).resolves.toBe(
      'rest:a',
    );
    const forced = backends({ FULLSTORY_BACKEND: 'test.echo=rest' });
    await expect(forced.run(capability({ rest: unavailable }), 'a')).rejects.toBeInstanceOf(
      BackendUnavailableError,
    );
  });

  it('says which backends a capability runs on when forced onto one it lacks', async () => {
    const forced = backends({ FULLSTORY_BACKEND: 'test.echo=rest' });
    await expect(forced.run(capability({ rest: undefined }), 'a')).rejects.toMatchObject({
      exitCode: ExitCode.Usage,
      message: "test.echo can't run on rest yet.",
      hint: 'It runs on: mcp. Change FULLSTORY_BACKEND.',
    });
  });

  it('skips a global choice where the capability has no adapter for it', async () => {
    const mcpOnly = capability({ rest: undefined });
    await expect(backends({ FULLSTORY_BACKEND: 'rest' }).run(mcpOnly, 'a')).resolves.toBe('mcp:a');
  });

  describe('compare mode', () => {
    it('reports when both backends match and keeps the serving output', async () => {
      const reports: string[] = [];
      const same = capability({ mcp: async () => 'x', rest: async () => 'x' });
      const output = await backends({ FULLSTORY_BACKEND_COMPARE: '1' }, m => reports.push(m)).run(
        same,
        'a',
      );
      expect(output).toBe('x');
      expect(reports).toEqual(['compare test.echo: mcp and rest match.']);
    });

    it('reports differences without changing the result', async () => {
      const reports: string[] = [];
      const output = await backends({ FULLSTORY_BACKEND_COMPARE: '1' }, m => reports.push(m)).run(
        capability(),
        'a',
      );
      expect(output).toBe('mcp:a');
      expect(reports).toEqual([
        'compare test.echo: mcp and rest differ at $ (mcp: "mcp:a", rest: "rest:a").',
      ]);
    });

    it('names the first path that differs, in one line', async () => {
      const reports: string[] = [];
      const rows = capability({
        mcp: async () => ({ rows: [{ name: 'a' }, { name: 'b', n: 1 }] }) as never,
        rest: async () => ({ rows: [{ name: 'a' }, { name: 'c', n: 2 }] }) as never,
      });
      await backends({ FULLSTORY_BACKEND_COMPARE: '1' }, m => reports.push(m)).run(rows, 'a');
      expect(reports).toEqual([
        'compare test.echo: mcp and rest differ at $.rows[1].name (mcp: "b", rest: "c").',
      ]);
    });

    it('names a value only one side has', async () => {
      const reports: string[] = [];
      const extra = capability({
        mcp: async () => ({ rows: [1] }) as never,
        rest: async () => ({ rows: [1, 2] }) as never,
      });
      await backends({ FULLSTORY_BACKEND_COMPARE: '1' }, m => reports.push(m)).run(extra, 'a');
      expect(reports).toEqual([
        'compare test.echo: mcp and rest differ at $.rows[1] (mcp: undefined, rest: 2).',
      ]);
    });

    it('cuts long values', async () => {
      const reports: string[] = [];
      const long = capability({
        mcp: async () => 'm'.repeat(5000),
        rest: async () => 'r'.repeat(5000),
      });
      await backends({ FULLSTORY_BACKEND_COMPARE: '1' }, m => reports.push(m)).run(long, 'a');
      expect(reports).toHaveLength(1);
      expect(reports[0]).not.toContain('\n');
      expect(reports[0]?.length).toBeLessThan(500);
      expect(reports[0]).toContain(`"${'m'.repeat(199)}...`);
    });

    it('writes 8-bit control characters in a value as escapes', async () => {
      const reports: string[] = [];
      const odd = capability({
        mcp: async () => ({ name: 'm\u009fx' }) as never,
        rest: async () => ({ name: 'y' }) as never,
      });
      await backends({ FULLSTORY_BACKEND_COMPARE: '1' }, m => reports.push(m)).run(odd, 'a');
      expect(reports).toEqual([
        'compare test.echo: mcp and rest differ at $.name (mcp: "m\\u009fx", rest: "y").',
      ]);
    });

    it('shows values that differ only in invisible characters as different', async () => {
      const reports: string[] = [];
      const odd = capability({
        mcp: async () => ({ name: 'a\u2028b\u007f\u200b' }) as never,
        rest: async () => ({ name: 'a b ' }) as never,
      });
      await backends({ FULLSTORY_BACKEND_COMPARE: '1' }, m => reports.push(m)).run(odd, 'a');
      expect(reports).toEqual([
        String.raw`compare test.echo: mcp and rest differ at $.name (mcp: "a\u2028b\u007f\u200b", rest: "a b ").`,
      ]);
    });

    it.each([
      ['an escape sequence', 'a\u001b]0;T\u0007b', String.raw`$.props["a\u001b]0;T\u0007b"]`],
      ['a hidden character', 'a\u200bb', String.raw`$.props["a\u200bb"]`],
      ['a space', 'a b', '$.props["a b"]'],
      ['a leading digit', '1a', '$.props["1a"]'],
    ])('quotes a key with %s in the path', async (_name, key, path) => {
      const reports: string[] = [];
      const odd = capability({
        mcp: async () => ({ props: { [key]: 1 } }) as never,
        rest: async () => ({ props: { ab: 1 } }) as never,
      });
      await backends({ FULLSTORY_BACKEND_COMPARE: '1' }, m => reports.push(m)).run(odd, 'a');
      expect(reports).toEqual([
        `compare test.echo: mcp and rest differ at ${path} (mcp: 1, rest: undefined).`,
      ]);
    });

    it('cuts a long path', async () => {
      const reports: string[] = [];
      const key = 'k'.repeat(400);
      const long = capability({
        mcp: async () => ({ [key]: 1 }) as never,
        rest: async () => ({}) as never,
      });
      await backends({ FULLSTORY_BACKEND_COMPARE: '1' }, m => reports.push(m)).run(long, 'a');
      expect(reports).toEqual([
        `compare test.echo: mcp and rest differ at $.${'k'.repeat(198)}... (mcp: 1, rest: undefined).`,
      ]);
    });

    it.each([
      ['an escape', `${'L'.repeat(197)}\u009f`, 'L'.repeat(197)],
      ['a JSON escape', `${'L'.repeat(198)}\n`, 'L'.repeat(198)],
      ['an emoji', `${'L'.repeat(198)}\u{1f600}`, 'L'.repeat(198)],
      ['a pair of escapes', `${'L'.repeat(193)}\u{e0001}`, 'L'.repeat(193)],
    ])('cuts a long value before %s, never inside it', async (_name, value, kept) => {
      const reports: string[] = [];
      const long = capability({ mcp: async () => value, rest: async () => 'r' });
      await backends({ FULLSTORY_BACKEND_COMPARE: '1' }, m => reports.push(m)).run(long, 'a');
      expect(reports).toEqual([
        `compare test.echo: mcp and rest differ at $ (mcp: "${kept}..., rest: "r").`,
      ]);
    });

    const controlCharacter = /[\p{Cc}\p{Zl}\p{Zp}]/u;

    it('keeps a multi-line failure on one line with no control characters', async () => {
      const reports: string[] = [];
      const failing = capability({
        serves: 'rest',
        mcp: () =>
          Promise.reject(
            new FullstoryError('first part\nsecond \u001b[2Jred\u009b0m\r\u2028end', {
              exitCode: ExitCode.InvalidSpec,
            }),
          ),
      });
      await backends({ FULLSTORY_BACKEND_COMPARE: '1' }, m => reports.push(m)).run(failing, 'a');
      expect(reports).toHaveLength(1);
      expect(reports[0]).not.toMatch(controlCharacter);
      expect(reports[0]).toContain('compare test.echo: mcp failed: first part second red  end');
    });

    it('keeps a difference on one line when a key or value holds control characters', async () => {
      const reports: string[] = [];
      const odd = capability({
        mcp: async () => ({ 'a\nb\u001b[2J': 'x\u009b\u007f' }) as never,
        rest: async () => ({ 'a\nb\u001b[2J': 'y' }) as never,
      });
      await backends({ FULLSTORY_BACKEND_COMPARE: '1' }, m => reports.push(m)).run(odd, 'a');
      expect(reports).toHaveLength(1);
      expect(reports[0]).not.toMatch(controlCharacter);
      expect(reports[0]).toContain(String.raw`differ at $["a\nb\u001b[2J"] `);
    });

    it('finds no difference between outputs that print the same JSON', async () => {
      const reports: string[] = [];
      const optional = capability({
        mcp: async () => ({ name: 'a', hint: undefined }) as never,
        rest: async () => ({ name: 'a' }) as never,
      });
      await backends({ FULLSTORY_BACKEND_COMPARE: '1' }, m => reports.push(m)).run(optional, 'a');
      expect(reports).toEqual(['compare test.echo: mcp and rest match.']);
    });

    it('keeps the result when the other backend fails', async () => {
      const reports: string[] = [];
      const failing = capability({
        rest: () => Promise.reject(new FullstoryError('boom', { exitCode: ExitCode.Retryable })),
      });
      const output = await backends({ FULLSTORY_BACKEND_COMPARE: '1' }, m => reports.push(m)).run(
        failing,
        'a',
      );
      expect(output).toBe('mcp:a');
      expect(reports).toEqual(['compare test.echo: rest failed: boom']);
    });

    it('reports a REST 404 the way the command would, since compare has no fallback', async () => {
      const reports: string[] = [];
      const missing = capability({
        rest: () =>
          Promise.reject(
            new BackendUnavailableError("GET /v3beta/x isn't available.", {
              exitCode: ExitCode.Unexpected,
              withoutFallback: new FullstoryError(
                'GET /v3beta/x failed with HTTP 404. no such metric',
                {
                  exitCode: ExitCode.InvalidSpec,
                },
              ),
            }),
          ),
      });
      await backends({ FULLSTORY_BACKEND_COMPARE: '1' }, m => reports.push(m)).run(missing, 'a');
      expect(reports).toEqual([
        'compare test.echo: rest failed: GET /v3beta/x failed with HTTP 404. no such metric',
      ]);
    });

    it('also runs when FULLSTORY_BACKEND forces a backend', async () => {
      const reports: string[] = [];
      const output = await backends(
        { FULLSTORY_BACKEND: 'rest', FULLSTORY_BACKEND_COMPARE: '1' },
        m => reports.push(m),
      ).run(capability(), 'a');
      expect(output).toBe('rest:a');
      expect(reports).toEqual([
        'compare test.echo: rest and mcp differ at $ (rest: "rest:a", mcp: "mcp:a").',
      ]);
    });

    it('skips a capability with no adapter on the other backend', async () => {
      const reports: string[] = [];
      const mcpOnly = capability({ rest: undefined });
      const output = await backends({ FULLSTORY_BACKEND_COMPARE: '1' }, m => reports.push(m)).run(
        mcpOnly,
        'a',
      );
      expect(output).toBe('mcp:a');
      expect(reports).toEqual([]);
    });

    it.each(['true', 'yes', ' YES '])('turns on with %j', async value => {
      const reports: string[] = [];
      await backends({ FULLSTORY_BACKEND_COMPARE: value }, m => reports.push(m)).run(
        capability(),
        'a',
      );
      expect(reports).toHaveLength(1);
    });

    it.each(['on', '2', '0'])('ignores %j', async value => {
      const reports: string[] = [];
      await backends({ FULLSTORY_BACKEND_COMPARE: value }, m => reports.push(m)).run(
        capability(),
        'a',
      );
      expect(reports).toEqual([]);
    });

    it('never runs a capability with side effects twice', async () => {
      const reports: string[] = [];
      let restCalls = 0;
      const creates = capability({
        readOnly: false,
        rest: async () => {
          restCalls++;
          return 'r';
        },
      });
      await backends({ FULLSTORY_BACKEND_COMPARE: '1' }, m => reports.push(m)).run(creates, 'a');
      expect(restCalls).toBe(0);
      expect(reports).toEqual([]);
    });
  });
});

describe('Backends against REST errors', () => {
  let fake: FakeFullstory | undefined;
  afterEach(async () => {
    await fake?.close();
    fake = undefined;
  });

  /** Backends whose REST transport talks to a fake that answers every route with `status`. */
  async function backendsAnswering(
    status: number | NonNullable<FakeOptions['route']>,
    env: Record<string, string> = {},
  ) {
    fake = await startFakeFullstory({
      route:
        typeof status === 'number'
          ? () => ({ status, body: { message: 'metric m-9 not found' } })
          : status,
    });
    const rest = new RestClient(
      {
        apiUrl: fake.url,
        org: undefined,
        credential: { kind: 'apiKey', apiKey: 'na1.key' },
        requestHeaders: async () => ({ Authorization: 'Bearer na1.key' }),
      },
      { fetch },
    );
    return new Backends({ transports: { ...transports, rest }, env, repoCheckout: true });
  }

  const getMetric = capability({
    id: 'metrics.get',
    rest: async (_input, rest) => (await rest.request<string>('GET', '/v3beta/metrics/m-9')) ?? '',
  });
  const notFound = {
    exitCode: ExitCode.InvalidSpec,
    message: 'GET /v3beta/metrics/m-9 failed with HTTP 404. metric m-9 not found',
  };

  it('reports a 404 as bad input when the backend is forced to REST', async () => {
    const forced = await backendsAnswering(404, { FULLSTORY_BACKEND: 'rest' });
    await expect(forced.run(getMetric, 'a')).rejects.toMatchObject(notFound);
  });

  it('reports a 404 as bad input for a capability with no MCP adapter', async () => {
    const restOnly = await backendsAnswering(404);
    await expect(
      restOnly.run(capability({ ...getMetric, serves: 'rest', mcp: undefined }), 'a'),
    ).rejects.toMatchObject(notFound);
  });

  // The first request already ran, so MCP could repeat what it did, such as a create.
  it.each([
    [404, ExitCode.InvalidSpec, 'GET /v3beta/things/t-1 failed with HTTP 404. not here'],
    [405, ExitCode.Unexpected, "GET /v3beta/things/t-1 isn't available. not here"],
    [501, ExitCode.Unexpected, "GET /v3beta/things/t-1 isn't available. not here"],
  ] as const)(
    'does not fall back to MCP on a %i after an earlier REST request',
    async (status, exitCode, message) => {
      const servesRest = await backendsAnswering(request =>
        request.method === 'POST'
          ? { status: 200, body: { id: 't-1' } }
          : { status, body: { message: 'not here' } },
      );
      let mcpCalls = 0;
      const createsThenReads = capability({
        serves: 'rest',
        readOnly: false,
        mcp: async input => {
          mcpCalls += 1;
          return `mcp:${input}`;
        },
        rest: async (_input, rest) => {
          const created = await rest.request<{ id: string }>('POST', '/v3beta/things', {});
          return (await rest.request<string>('GET', `/v3beta/things/${created?.id}`)) ?? '';
        },
      });
      await expect(servesRest.run(createsThenReads, 'a')).rejects.toMatchObject({
        exitCode,
        message,
        status,
      });
      expect(mcpCalls).toBe(0);
    },
  );

  // A request that started second may already have finished, such as a create.
  it('does not fall back when another REST request ran at the same time', async () => {
    let created = 0;
    let mcpCalls = 0;
    const rest: RestTransport = {
      async request<T>(method: string): Promise<T | undefined> {
        if (method === 'POST') {
          created += 1;
          return undefined;
        }
        await new Promise(resolve => setTimeout(resolve, 20));
        throw new BackendUnavailableError('GET /v3beta/x failed with HTTP 404.', {
          exitCode: ExitCode.InvalidSpec,
        });
      },
    };
    const parallel = capability({
      serves: 'rest',
      readOnly: false,
      mcp: async input => {
        mcpCalls += 1;
        return `mcp:${input}`;
      },
      rest: async (_input, transport) => {
        await Promise.all([
          transport.request('GET', '/v3beta/x'),
          transport.request('POST', '/v3beta/x', {}),
        ]);
        return 'rest';
      },
    });
    const parallelBackends = new Backends({
      transports: { ...transports, rest },
      env: {},
      repoCheckout: true,
    });
    await expect(parallelBackends.run(parallel, 'a')).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
      message: 'GET /v3beta/x failed with HTTP 404.',
    });
    expect(created).toBe(1);
    expect(mcpCalls).toBe(0);
  });

  // The adapter decides what to throw, so the count is checked when the adapter fails.
  it('does not fall back when the adapter sent another request before it failed', async () => {
    let created = 0;
    let mcpCalls = 0;
    const rest: RestTransport = {
      async request<T>(method: string): Promise<T | undefined> {
        if (method === 'POST') {
          created += 1;
          return undefined;
        }
        throw new BackendUnavailableError('GET /v3beta/x failed with HTTP 404.', {
          exitCode: ExitCode.InvalidSpec,
        });
      },
    };
    const retriesElsewhere = capability({
      serves: 'rest',
      readOnly: false,
      mcp: async input => {
        mcpCalls += 1;
        return `mcp:${input}`;
      },
      rest: async (_input, transport) => {
        try {
          await transport.request('GET', '/v3beta/x');
        } catch (error) {
          await transport.request('POST', '/v3beta/older-route', {});
          throw error;
        }
        return 'rest';
      },
    });
    const sequential = new Backends({
      transports: { ...transports, rest },
      env: {},
      repoCheckout: true,
    });
    await expect(sequential.run(retriesElsewhere, 'a')).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
      message: 'GET /v3beta/x failed with HTTP 404.',
    });
    expect(created).toBe(1);
    expect(mcpCalls).toBe(0);
  });

  // MCP has taken over by then, so a request that starts late must not run.
  it('refuses a REST request the adapter starts after it failed', async () => {
    let created = 0;
    let mcpCalls = 0;
    let late: Promise<unknown> | undefined;
    const rest: RestTransport = {
      async request<T>(method: string): Promise<T | undefined> {
        if (method === 'POST') {
          created += 1;
          return undefined;
        }
        throw new BackendUnavailableError('GET /v3beta/x failed with HTTP 404.', {
          exitCode: ExitCode.InvalidSpec,
        });
      },
    };
    const startsLate = capability({
      serves: 'rest',
      readOnly: false,
      mcp: async input => {
        mcpCalls += 1;
        return `mcp:${input}`;
      },
      rest: async (_input, transport) => {
        late = new Promise(resolve => setTimeout(resolve, 20)).then(() =>
          transport.request('POST', '/v3beta/x', {}),
        );
        late.catch(() => undefined);
        await transport.request('GET', '/v3beta/x');
        return 'rest';
      },
    });
    const lateBackends = new Backends({
      transports: { ...transports, rest },
      env: {},
      repoCheckout: true,
    });
    await expect(lateBackends.run(startsLate, 'a')).resolves.toBe('mcp:a');
    await expect(late).rejects.toMatchObject({
      exitCode: ExitCode.Unexpected,
      message: 'POST /v3beta/x started after its capability finished.',
    });
    expect(created).toBe(0);
    expect(mcpCalls).toBe(1);
  });

  it('refuses a REST request the adapter starts after it succeeded', async () => {
    let posts = 0;
    let late: Promise<unknown> | undefined;
    const rest: RestTransport = {
      async request<T>(method: string): Promise<T | undefined> {
        if (method === 'POST') posts += 1;
        return undefined;
      },
    };
    const startsLate = capability({
      serves: 'rest',
      rest: async (_input, transport) => {
        late = new Promise(resolve => setTimeout(resolve, 20)).then(() =>
          transport.request('POST', '/v3beta/x', {}),
        );
        late.catch(() => undefined);
        await transport.request('GET', '/v3beta/x');
        return 'rest';
      },
    });
    const lateBackends = new Backends({
      transports: { ...transports, rest },
      env: {},
      repoCheckout: true,
    });
    await expect(lateBackends.run(startsLate, 'a')).resolves.toBe('rest');
    await expect(late).rejects.toMatchObject({
      exitCode: ExitCode.Unexpected,
      message: 'POST /v3beta/x started after its capability finished.',
    });
    expect(posts).toBe(0);
  });

  it('still falls back to MCP on a 404 when it serves from REST', async () => {
    const servesRest = await backendsAnswering(404);
    await expect(servesRest.run({ ...getMetric, serves: 'rest' }, 'a')).resolves.toBe('mcp:a');
  });

  it.each([405, 501])(
    'says a %i is not available, exit 1, when the backend is forced to REST',
    async status => {
      const forced = await backendsAnswering(status, { FULLSTORY_BACKEND: 'rest' });
      await expect(forced.run(getMetric, 'a')).rejects.toMatchObject({
        exitCode: ExitCode.Unexpected,
        message: "GET /v3beta/metrics/m-9 isn't available. metric m-9 not found",
      });
    },
  );

  // These can come after the request ran, so falling back could run a create twice.
  it.each([
    [409, 'GET /v3beta/metrics/m-9 failed with HTTP 409.'],
    [410, 'GET /v3beta/metrics/m-9 failed with HTTP 410.'],
    [413, 'GET /v3beta/metrics/m-9 failed with HTTP 413.'],
    [429, 'Too many requests to GET /v3beta/metrics/m-9.'],
    [500, 'GET /v3beta/metrics/m-9 failed with HTTP 500.'],
    [502, 'GET /v3beta/metrics/m-9 failed with HTTP 502.'],
    [503, 'GET /v3beta/metrics/m-9 failed with HTTP 503.'],
    [504, 'GET /v3beta/metrics/m-9 failed with HTTP 504.'],
  ])('does not fall back to MCP on a REST %i', async (status, message) => {
    const servesRest = await backendsAnswering(status);
    let mcpRan = false;
    const create = capability({
      ...getMetric,
      serves: 'rest',
      readOnly: false,
      mcp: async () => {
        mcpRan = true;
        return 'mcp';
      },
    });
    await expect(servesRest.run(create, 'a')).rejects.toThrow(`${message} metric m-9 not found`);
    expect(mcpRan).toBe(false);
  });
});

describe('outside a repo checkout', () => {
  it('ignores FULLSTORY_BACKEND and FULLSTORY_BACKEND_COMPARE, with one debug line', async () => {
    const logs: string[] = [];
    const reports: string[] = [];
    const published = new Backends({
      transports,
      env: { FULLSTORY_BACKEND: 'rest', FULLSTORY_BACKEND_COMPARE: '1' },
      repoCheckout: false,
      log: message => logs.push(message),
      report: message => reports.push(message),
    });
    await expect(published.run(capability(), 'a')).resolves.toBe('mcp:a');
    await expect(published.run(capability(), 'b')).resolves.toBe('mcp:b');
    expect(reports).toEqual([]);
    expect(logs.filter(line => line.includes('repo checkout'))).toEqual([
      'FULLSTORY_BACKEND and FULLSTORY_BACKEND_COMPARE only work from a repo checkout, so they are ignored.',
    ]);
  });

  it('never fails on a FULLSTORY_BACKEND it ignores', async () => {
    const published = new Backends({
      transports,
      env: { FULLSTORY_BACKEND: 'grpc' },
      repoCheckout: false,
    });
    await expect(published.run(capability(), 'a')).resolves.toBe('mcp:a');
  });

  it('logs nothing when neither is set', async () => {
    const logs: string[] = [];
    const published = new Backends({
      transports,
      env: {},
      repoCheckout: false,
      log: message => logs.push(message),
    });
    await published.run(capability(), 'a');
    expect(logs.filter(line => line.includes('repo checkout'))).toEqual([]);
  });
});

describe('runsFromRepoCheckout', () => {
  function moduleIn(folders: string[]): { url: string; cleanup: () => void } {
    const root = mkdtempSync(join(tmpdir(), 'fs-core-'));
    for (const folder of folders) mkdirSync(join(root, folder, 'backend'), { recursive: true });
    return {
      url: pathToFileURL(join(root, 'dist', 'backend', 'backends.js')).href,
      cleanup: () => rmSync(root, { recursive: true, force: true }),
    };
  }

  it('is true when src sits next to dist', () => {
    const layout = moduleIn(['dist', 'src']);
    try {
      expect(runsFromRepoCheckout(layout.url)).toBe(true);
    } finally {
      layout.cleanup();
    }
  });

  it('is false for the published package, which has only dist', () => {
    const layout = moduleIn(['dist']);
    try {
      expect(runsFromRepoCheckout(layout.url)).toBe(false);
    } finally {
      layout.cleanup();
    }
  });
});
