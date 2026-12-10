import { describe, expect, it } from 'vitest';
import { Backends, parseBackendSelection } from '../src/backend/backends.ts';
import { type Capability, defineCapability } from '../src/backend/capability.ts';
import type { McpTransport } from '../src/backend/mcp.ts';
import type { RestTransport } from '../src/backend/rest.ts';
import { BackendUnavailableError } from '../src/backend/transport.ts';
import { ExitCode } from '../src/exit-codes.ts';
import { FullstoryError } from '../src/http.ts';

const transports = {
  mcp: { callTool: async () => ({ structured: {}, text: '' }) } satisfies McpTransport,
  rest: { request: async () => ({}) as never } satisfies RestTransport,
};

function backends(env: Record<string, string> = {}, report?: (message: string) => void) {
  return new Backends({ transports, env, ...(report && { report }) });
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

  it.each(['grpc', 'x=grpc', '=rest'])('rejects %s as a usage error', value => {
    expect(() => parseBackendSelection(value)).toThrow(FullstoryError);
    try {
      parseBackendSelection(value);
    } catch (error) {
      expect((error as FullstoryError).exitCode).toBe(ExitCode.Usage);
    }
  });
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

  it('skips a global choice where the capability has no adapter for it', async () => {
    const mcpOnly = capability({ rest: undefined });
    await expect(backends({ FULLSTORY_BACKEND: 'rest' }).run(mcpOnly, 'a')).resolves.toBe('mcp:a');
  });

  it('reports a per-capability choice it cannot honor', async () => {
    const mcpOnly = capability({ rest: undefined });
    await expect(
      backends({ FULLSTORY_BACKEND: 'test.echo=rest' }).run(mcpOnly, 'a'),
    ).rejects.toMatchObject({ exitCode: ExitCode.Usage });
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
      expect(reports[0]).toContain('differ');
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
