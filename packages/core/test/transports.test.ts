import { afterEach, describe, expect, it } from 'vitest';
import {
  McpClient,
  removeDataMarks,
  ToolUnavailableError,
  withToolFallback,
} from '../src/backend/mcp.ts';
import { RestClient } from '../src/backend/rest.ts';
import { BackendUnavailableError, type Connection } from '../src/backend/transport.ts';
import { ExitCode } from '../src/exit-codes.ts';
import { parseJson } from '../src/http.ts';
import {
  type FakeFullstory,
  FakeHttpError,
  type FakeOptions,
  type McpRequest,
  RpcError,
  startFakeFullstory,
} from './support/fake-fullstory.ts';

let fake: FakeFullstory;
afterEach(async () => {
  await fake?.close();
});

/** A connection whose token changes when refreshed, like a login. */
function connection(): Connection & { refreshes: number } {
  const state = {
    apiUrl: '',
    org: 'o-1-na1' as string | undefined,
    refreshes: 0,
    async requestHeaders(options?: { refresh?: boolean }) {
      if (options?.refresh) state.refreshes++;
      return { Authorization: `Bearer token-${state.refreshes}`, 'Mcp-Param-OrgId': 'o-1-na1' };
    },
  };
  return state;
}

function mcpServer(tools: Record<string, (args: Record<string, unknown>) => unknown>) {
  return (request: McpRequest) => {
    if (request.method === 'initialize') return { protocolVersion: '2025-06-18', capabilities: {} };
    if (request.method === 'tools/call') {
      const tool = tools[request.params?.name ?? ''];
      if (!tool) return { content: [{ type: 'text', text: 'unknown tool' }], isError: true };
      return tool(request.params?.arguments ?? {});
    }
    return {};
  };
}

async function mcpClient(tools: Parameters<typeof mcpServer>[0]) {
  fake = await startFakeFullstory({ mcp: mcpServer(tools) });
  const conn = connection();
  conn.apiUrl = fake.url;
  return { client: new McpClient(conn, { fetch, clientVersion: '1.2.3' }), conn };
}

describe('McpClient', () => {
  it('returns structuredContent and sends the credential and org', async () => {
    const { client } = await mcpClient({
      echo: args => ({ content: [{ type: 'text', text: 'ok' }], structuredContent: args }),
    });
    const result = await client.callTool('echo', { a: 1 });
    expect(result).toEqual({ structured: { org_id: 'o-1-na1', a: 1 }, text: 'ok' });
    expect(fake.mcpHeaders.at(-1)?.authorization).toBe('Bearer token-0');
    expect(fake.mcpHeaders.at(-1)?.['mcp-param-orgid']).toBe('o-1-na1');
  });

  it('parses JSON text when the tool sends no structuredContent', async () => {
    const { client } = await mcpClient({
      echo: () => ({ content: [{ type: 'text', text: '{"b":2}' }] }),
    });
    expect((await client.callTool('echo', {})).structured).toEqual({ b: 2 });
  });

  it('initializes once for several calls', async () => {
    const { client } = await mcpClient({ echo: () => ({ content: [] }) });
    await client.callTool('echo', {});
    await client.callTool('echo', {});
    // initialize, initialized notification, then two calls.
    expect(fake.mcpHeaders).toHaveLength(4);
  });

  it('turns a handler error into an auth error when a person must act', async () => {
    fake = await startFakeFullstory({
      mcp: request =>
        request.method === 'tools/call'
          ? new RpcError(0, 'MCP access is disabled for your organization')
          : {},
    });
    const conn = connection();
    conn.apiUrl = fake.url;
    await expect(
      new McpClient(conn, { fetch, clientVersion: '1' }).callTool('echo', {}),
    ).rejects.toMatchObject({ exitCode: ExitCode.Auth });
  });

  it('reports an unknown tool as missing for this org', async () => {
    fake = await startFakeFullstory({
      mcp: request =>
        request.method === 'tools/call' ? new RpcError(-32602, 'unknown tool "nope"') : {},
    });
    const conn = connection();
    conn.apiUrl = fake.url;
    await expect(
      new McpClient(conn, { fetch, clientVersion: '1' }).callTool('nope', {}),
    ).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      message: "This org doesn't offer nope to the CLI.",
    });
  });

  it('reports a tool hidden by a flag as unavailable, so a caller can fall back', async () => {
    const { client } = await mcpClient({
      v2_get: () => ({
        content: [{ type: 'text', text: 'Tool "v2_get" is not available for org o-1-na1.' }],
        isError: true,
      }),
      get: () => ({ content: [], structuredContent: { from: 'v1' } }),
    });
    await expect(client.callTool('v2_get', {})).rejects.toBeInstanceOf(ToolUnavailableError);
    const result = await withToolFallback(
      () => client.callTool('v2_get', {}),
      () => client.callTool('get', {}),
    );
    expect(result.structured).toEqual({ from: 'v1' });
  });

  it('does not fall back on other failures', async () => {
    const { client } = await mcpClient({
      v2_get: () => ({ content: [{ type: 'text', text: 'bad filter' }], isError: true }),
    });
    let fellBack = false;
    await expect(
      withToolFallback(
        () => client.callTool('v2_get', {}),
        async () => {
          fellBack = true;
          return { structured: {}, text: '' };
        },
      ),
    ).rejects.toMatchObject({ exitCode: ExitCode.InvalidSpec });
    expect(fellBack).toBe(false);
  });

  it('asks a person to act when the org or user has no MCP access', async () => {
    const { client } = await mcpClient({
      gated: () => ({
        content: [
          {
            type: 'text',
            text: 'You do not have access to the Fullstory MCP. Contact your Fullstory administrator.',
          },
        ],
        isError: true,
      }),
    });
    await expect(client.callTool('gated', {})).rejects.toMatchObject({ exitCode: ExitCode.Auth });
  });

  it('turns a tool error into an invalid spec error with its message', async () => {
    const { client } = await mcpClient({
      fail: () => ({ content: [{ type: 'text', text: 'segment_id is required' }], isError: true }),
    });
    await expect(client.callTool('fail', {})).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
      message: 'segment_id is required',
    });
  });

  it('refreshes the login once after a 401', async () => {
    let calls = 0;
    fake = await startFakeFullstory({
      mcp: (request, headers) => {
        calls++;
        if (headers.authorization === 'Bearer token-0') return new FakeHttpError(401);
        return mcpServer({ echo: () => ({ content: [{ type: 'text', text: '{}' }] }) })(request);
      },
    });
    const conn = connection();
    conn.apiUrl = fake.url;
    await new McpClient(conn, { fetch, clientVersion: '1' }).callTool('echo', {});
    expect(conn.refreshes).toBeGreaterThanOrEqual(1);
    expect(calls).toBeGreaterThan(1);
  });

  it('says to retry after a 429', async () => {
    fake = await startFakeFullstory({ mcp: () => new FakeHttpError(429) });
    const conn = connection();
    conn.apiUrl = fake.url;
    await expect(
      new McpClient(conn, { fetch, clientVersion: '1' }).callTool('echo', {}),
    ).rejects.toMatchObject({ exitCode: ExitCode.Retryable });
  });
});

describe('removeDataMarks', () => {
  it('puts the spaces back in every string', () => {
    expect(removeDataMarks({ name: 'John^Doe', tags: ['New^York'], n: 3 })).toEqual({
      name: 'John Doe',
      tags: ['New York'],
      n: 3,
    });
  });
});

describe('RestClient', () => {
  async function restClient(route: NonNullable<FakeOptions['route']>) {
    fake = await startFakeFullstory({ route });
    const conn = connection();
    conn.apiUrl = fake.url;
    return new RestClient(conn, { fetch });
  }

  it('sends JSON and returns the parsed body', async () => {
    const client = await restClient(request =>
      request.path === '/v3beta/echo' ? { status: 200, body: { got: request.body } } : undefined,
    );
    await expect(client.request('POST', '/v3beta/echo', { a: 1 })).resolves.toEqual({
      got: { a: 1 },
    });
  });

  it('reports a missing route as unavailable, so MCP can take over', async () => {
    const client = await restClient(() => undefined);
    await expect(client.request('GET', '/v3beta/nope')).rejects.toBeInstanceOf(
      BackendUnavailableError,
    );
  });

  it('maps a 400 to an invalid spec error with the server message', async () => {
    const client = await restClient(() => ({ status: 400, body: { message: 'bad measure' } }));
    await expect(client.request('POST', '/v3beta/x', {})).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
      message: expect.stringContaining('bad measure'),
    });
  });
});

describe('parseJson', () => {
  it('keeps 64-bit IDs exact by reading them as strings', () => {
    expect(parseJson('{"device_id":5446011893563443069,"n":12,"x":1.5}')).toEqual({
      device_id: '5446011893563443069',
      n: 12,
      x: 1.5,
    });
  });
});
