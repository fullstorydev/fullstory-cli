import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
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
  FakeRawResponse,
  type McpRequest,
  RpcError,
  startFakeFullstory,
} from './support/fake-fullstory.ts';

let fake: FakeFullstory;
afterEach(async () => {
  await fake?.close();
});

type TestConnection = Connection & { refreshes: number; refused: (string | undefined)[] };

/** A connection whose token changes when refreshed, like a login, or a fixed API key. */
function connection(kind: 'login' | 'apiKey' = 'login'): TestConnection {
  const state: TestConnection = {
    apiUrl: '',
    org: kind === 'login' ? 'o-1-na1' : undefined,
    credential:
      kind === 'login'
        ? { kind, orgs: ['o-1-na1'], region: 'na1', apiUrl: '', email: undefined }
        : { kind, apiKey: 'na1.key' },
    refreshes: 0,
    refused: [],
    async requestHeaders(options) {
      if (options?.refresh) {
        state.refreshes++;
        state.refused.push(options.refused?.Authorization);
      }
      if (kind === 'apiKey') return { Authorization: 'Bearer na1.key' };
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

/** A client for a fake MCP server that answers each tools/call with `answer`. */
async function mcpClientAnswering(
  answer: (request: McpRequest) => unknown,
  kind: 'login' | 'apiKey' = 'login',
) {
  fake = await startFakeFullstory({
    mcp: request => (request.method === 'tools/call' ? answer(request) : mcpServer({})(request)),
  });
  const conn = connection(kind);
  conn.apiUrl = fake.url;
  return { client: new McpClient(conn, { fetch, clientVersion: '1' }), conn };
}

/** A JSON-RPC answer written by hand, with any status and content type. */
function rawReply(status: number, contentType: string, body: (id?: number) => string) {
  return new FakeRawResponse((response, id) => {
    response.writeHead(status, { 'Content-Type': contentType });
    response.end(body(id));
  });
}

/** JSON replies that aren't a JSON-RPC response the CLI can use. */
const wrongShapes: [string, (id?: number) => string][] = [
  ['an object with no result or error', () => '{"status":"ok"}'],
  ['a response with no result', id => JSON.stringify({ jsonrpc: '2.0', id })],
  ['a JSON string', () => '"hello"'],
  ['JSON null', () => 'null'],
  ['the number 0', () => '0'],
  ['false', () => 'false'],
  ['an empty JSON string', () => '""'],
  ['a result that is text', id => JSON.stringify({ jsonrpc: '2.0', id, result: 'done' })],
  ['a result that is a list', id => JSON.stringify({ jsonrpc: '2.0', id, result: [] })],
  ['a result that is null', id => JSON.stringify({ jsonrpc: '2.0', id, result: null })],
  [
    'an error that is text next to a result',
    id => JSON.stringify({ jsonrpc: '2.0', id, error: 'boom', result: {} }),
  ],
];

/** Tool call results whose content isn't a list of parts, or whose text isn't a string. */
const wrongContents: [string, unknown][] = [
  ['null', null],
  ['text', 'hello'],
  ['an object', { type: 'text', text: 'x' }],
  ['a list holding null', [null]],
  ['a list holding text', ['x']],
  ['a text part whose text is a number', [{ type: 'text', text: 5 }]],
  ['a text part whose text is an object', [{ type: 'text', text: { toString: 1 } }]],
];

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

  it('prefers structuredContent over JSON text', async () => {
    const { client } = await mcpClient({
      echo: () => ({ content: [{ type: 'text', text: '{"b":2}' }], structuredContent: { a: 1 } }),
    });
    expect((await client.callTool('echo', {})).structured).toEqual({ a: 1 });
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

  it('sends the initialized notification after initialize', async () => {
    const { client } = await mcpClient({ echo: () => ({ content: [] }) });
    await client.callTool('echo', {});
    expect(fake.mcpMethods).toEqual(['initialize', 'notifications/initialized', 'tools/call']);
  });

  it('sends the protocol version on every request', async () => {
    const { client } = await mcpClient({ echo: () => ({ content: [] }) });
    await client.callTool('echo', {});
    expect(fake.mcpHeaders.map(headers => headers['mcp-protocol-version'])).toEqual([
      '2025-06-18',
      '2025-06-18',
      '2025-06-18',
    ]);
  });

  it('sends back the session ID the server gave at initialize', async () => {
    fake = await startFakeFullstory({
      mcp: request => {
        if (request.method !== 'initialize') return mcpServer({ echo: () => ({}) })(request);
        return new FakeRawResponse((response, id) => {
          response.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 's-1' });
          response.end(JSON.stringify({ jsonrpc: '2.0', id, result: {} }));
        });
      },
    });
    const conn = connection();
    conn.apiUrl = fake.url;
    await new McpClient(conn, { fetch, clientVersion: '1' }).callTool('echo', {});
    expect(fake.mcpHeaders.map(headers => headers['mcp-session-id'])).toEqual([
      undefined,
      's-1',
      's-1',
    ]);
  });

  it('reads the reply from an event stream', async () => {
    const { client } = await mcpClientAnswering(() =>
      rawReply(
        200,
        'text/event-stream',
        id =>
          `event: message\ndata: {"jsonrpc":"2.0","id":${id},"result":{"structuredContent":{"a":1}}}\n\n`,
      ),
    );
    expect((await client.callTool('echo', {})).structured).toEqual({ a: 1 });
  });

  it('joins the data lines of an event and takes the last event', async () => {
    const { client } = await mcpClientAnswering(() =>
      rawReply(
        200,
        'text/event-stream',
        id =>
          'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n' +
          `event: message\ndata: {"jsonrpc":"2.0","id":${id},\ndata: "result":{"structuredContent":{"a":1}}}\n\n`,
      ),
    );
    expect((await client.callTool('echo', {})).structured).toEqual({ a: 1 });
  });

  it('reads an event stream with CRLF line endings', async () => {
    const { client } = await mcpClientAnswering(() =>
      rawReply(
        200,
        'text/event-stream',
        id =>
          'event: message\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\n' +
          `event: message\r\ndata: {"jsonrpc":"2.0","id":${id},\r\ndata: "result":{"structuredContent":{"a":1}}}\r\n\r\n`,
      ),
    );
    expect((await client.callTool('echo', {})).structured).toEqual({ a: 1 });
  });

  it('turns a handler error into an auth error when a person must act', async () => {
    const { client } = await mcpClientAnswering(
      () => new RpcError(0, 'MCP access is disabled for your organization'),
    );
    await expect(client.callTool('echo', {})).rejects.toMatchObject({ exitCode: ExitCode.Auth });
  });

  it('reports an unknown tool as missing for this org', async () => {
    const { client } = await mcpClientAnswering(() => new RpcError(-32602, 'unknown tool "nope"'));
    await expect(client.callTool('nope', {})).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      message: "This org doesn't offer nope to the CLI.",
      hint: 'An admin may have turned off AI features for the org. If not, update the CLI.',
    });
  });

  it('reports a tool not found as missing for this org, whatever the code', async () => {
    const { client } = await mcpClientAnswering(() => new RpcError(-32602, 'tool not found: nope'));
    await expect(client.callTool('nope', {})).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      message: "This org doesn't offer nope to the CLI.",
    });
  });

  it('reports method not found as missing for this org, whatever the message', async () => {
    const { client } = await mcpClientAnswering(() => new RpcError(-32601, 'no such method'));
    await expect(client.callTool('nope', {})).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      message: "This org doesn't offer nope to the CLI.",
    });
  });

  it('reports invalid params as an invalid spec with the server message', async () => {
    const { client } = await mcpClientAnswering(() => new RpcError(-32602, 'limit must be > 0'));
    await expect(client.callTool('echo', {})).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
      message: 'Fullstory rejected the request: limit must be > 0',
    });
  });

  it('reports an unspecified handler error as unexpected', async () => {
    const { client } = await mcpClientAnswering(() => new RpcError(0, 'unspecified error'));
    await expect(client.callTool('echo', {})).rejects.toMatchObject({
      exitCode: ExitCode.Unexpected,
      message: 'Fullstory failed on echo.',
      hint: 'Try again. If it keeps failing, report it with the command you ran.',
    });
  });

  it.each([
    ['blank', '   '],
    ['not text', 42],
  ])('uses a generic message when the JSON-RPC error message is %s', async (_name, message) => {
    const { client } = await mcpClientAnswering(() =>
      rawReply(200, 'application/json', id =>
        JSON.stringify({ jsonrpc: '2.0', id, error: { code: 0, message } }),
      ),
    );
    await expect(client.callTool('echo', {})).rejects.toMatchObject({
      exitCode: ExitCode.Unexpected,
      message: 'Fullstory failed on echo.',
    });
  });

  it.each([
    'Tool "v2_get" is not available for org o-1-na1.',
    'You do not have access to tool "v2_get"',
  ])(
    "reports a tool the org can't use as unavailable, so a caller can fall back: %s",
    async text => {
      const { client } = await mcpClient({
        v2_get: () => ({
          content: [{ type: 'text', text }],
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
    },
  );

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

  it('says to retry when a tool reports a rate limit', async () => {
    const { client } = await mcpClient({
      busy: () => ({ content: [{ type: 'text', text: 'Rate limit exceeded' }], isError: true }),
    });
    await expect(client.callTool('busy', {})).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      hint: 'Try again in a minute.',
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
    expect(conn.refreshes).toBe(1);
    expect(conn.refused).toEqual(['Bearer token-0']);
    // initialize refused, initialize again, then the call.
    expect(calls).toBe(3);
  });

  it('fails with exit 3 when the refreshed login also gets a 401', async () => {
    fake = await startFakeFullstory({ mcp: () => new FakeHttpError(401) });
    const conn = connection();
    conn.apiUrl = fake.url;
    await expect(
      new McpClient(conn, { fetch, clientVersion: '1' }).callTool('echo', {}),
    ).rejects.toMatchObject({ exitCode: ExitCode.Auth, hint: 'Run fullstory login.' });
    expect(conn.refreshes).toBe(1);
    expect(fake.mcpHeaders).toHaveLength(2);
  });

  it('fails at once on a 401 with an API key', async () => {
    fake = await startFakeFullstory({ mcp: () => new FakeHttpError(401) });
    const conn = connection('apiKey');
    conn.apiUrl = fake.url;
    await expect(
      new McpClient(conn, { fetch, clientVersion: '1' }).callTool('echo', {}),
    ).rejects.toMatchObject({ exitCode: ExitCode.Auth, hint: 'Check FULLSTORY_API_KEY.' });
    expect(conn.refreshes).toBe(0);
    expect(fake.mcpHeaders).toHaveLength(1);
  });

  it('says to retry after a 429', async () => {
    fake = await startFakeFullstory({ mcp: () => new FakeHttpError(429) });
    const conn = connection();
    conn.apiUrl = fake.url;
    await expect(
      new McpClient(conn, { fetch, clientVersion: '1' }).callTool('echo', {}),
    ).rejects.toMatchObject({ exitCode: ExitCode.Retryable, hint: 'Try again in a minute.' });
  });

  it('says to retry after a 5xx', async () => {
    fake = await startFakeFullstory({ mcp: () => new FakeHttpError(503, 'down for a moment') });
    const conn = connection();
    conn.apiUrl = fake.url;
    await expect(
      new McpClient(conn, { fetch, clientVersion: '1' }).callTool('echo', {}),
    ).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      message: 'The Fullstory MCP server failed with HTTP 503. down for a moment',
      hint: 'Try again in a minute.',
    });
  });

  it('reports an HTTP 400 as a protocol problem with the server message', async () => {
    const { client } = await mcpClientAnswering(
      request =>
        new FakeHttpError(400, {
          jsonrpc: '2.0',
          id: (request as { id?: number }).id,
          error: { code: -32600, message: 'Bad Request: invalid session ID' },
        }),
    );
    await expect(client.callTool('echo', {})).rejects.toMatchObject({
      exitCode: ExitCode.Unexpected,
      message: 'The Fullstory MCP server failed with HTTP 400. Bad Request: invalid session ID',
    });
  });

  it('says to retry when a reply is empty', async () => {
    const { client } = await mcpClientAnswering(() => rawReply(200, 'application/json', () => ''));
    await expect(client.callTool('echo', {})).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      message: 'Fullstory sent an empty reply to tools/call.',
      hint: 'Try again in a minute.',
    });
  });

  it('says to retry when a reply is not JSON', async () => {
    const { client } = await mcpClientAnswering(() =>
      rawReply(200, 'text/html', () => '<html>proxy</html>'),
    );
    await expect(client.callTool('echo', {})).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      message: 'Fullstory sent a reply the CLI could not read.',
    });
  });

  it.each(wrongShapes)('says to retry when a tool call reply is %s', async (_name, body) => {
    const { client } = await mcpClientAnswering(() =>
      rawReply(200, 'application/json', id => body(id)),
    );
    await expect(client.callTool('echo', {})).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      message: 'Fullstory sent a reply the CLI could not read.',
      hint: 'Try again in a minute. If it keeps happening, update the CLI.',
    });
  });

  it.each(wrongContents)(
    'says to retry when a tool result content is %s',
    async (_name, content) => {
      const { client } = await mcpClient({ odd: () => ({ content }) });
      await expect(client.callTool('odd', {})).rejects.toMatchObject({
        exitCode: ExitCode.Retryable,
        message: 'Fullstory sent a reply the CLI could not read.',
      });
    },
  );

  it('reads a text part with no text as empty', async () => {
    const { client } = await mcpClient({ echo: () => ({ content: [{ type: 'text' }] }) });
    expect((await client.callTool('echo', {})).text).toBe('');
  });

  it('accepts a reply whose error is null next to a result', async () => {
    const { client } = await mcpClientAnswering(() =>
      rawReply(200, 'application/json', id =>
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          error: null,
          result: { content: [{ type: 'text', text: 'ok' }] },
        }),
      ),
    );
    expect((await client.callTool('echo', {})).text).toBe('ok');
  });

  it('counts only isError true as a tool error', async () => {
    const { client } = await mcpClient({
      odd: () => ({ content: [{ type: 'text', text: '{"a":1}' }], isError: 'false' }),
    });
    await expect(client.callTool('odd', {})).resolves.toEqual({
      structured: { a: 1 },
      text: '{"a":1}',
    });
  });

  it('says to retry when an event stream reply has the wrong shape', async () => {
    const { client } = await mcpClientAnswering(() =>
      rawReply(200, 'text/event-stream', () => 'event: message\ndata: {"status":"ok"}\n\n'),
    );
    await expect(client.callTool('echo', {})).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      message: 'Fullstory sent a reply the CLI could not read.',
    });
  });

  it('says to retry when a tool reports a quota', async () => {
    const { client } = await mcpClient({
      busy: () => ({ content: [{ type: 'text', text: 'Daily quota used up' }], isError: true }),
    });
    await expect(client.callTool('busy', {})).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      hint: 'Try again in a minute.',
    });
  });

  it('asks for both JSON and an event stream', async () => {
    const { client } = await mcpClient({ echo: () => ({ content: [] }) });
    await client.callTool('echo', {});
    for (const headers of fake.mcpHeaders) {
      expect(headers.accept).toContain('application/json');
      expect(headers.accept).toContain('text/event-stream');
    }
  });

  it('says to retry when a reply is only whitespace', async () => {
    const { client } = await mcpClientAnswering(() =>
      rawReply(200, 'application/json', () => '  \n '),
    );
    await expect(client.callTool('echo', {})).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      message: 'Fullstory sent an empty reply to tools/call.',
      hint: 'Try again in a minute.',
    });
  });

  it('says the host stopped answering when the body drops', async () => {
    const { client } = await mcpClientAnswering(
      () =>
        new FakeRawResponse(response => {
          response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '100' });
          response.write('{"jsonrpc"');
          setTimeout(() => response.socket?.destroy(), 20);
        }),
    );
    await expect(client.callTool('echo', {})).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      message: `${new URL(fake.url).host} stopped answering.`,
    });
  });

  it.each<[string, FakeOptions]>([
    [
      'initialize',
      {
        mcp: request =>
          request.method === 'initialize' ? new FakeRawResponse(() => {}) : mcpServer({})(request),
      },
    ],
    [
      'notifications/initialized',
      { mcp: mcpServer({}), mcpNotification: new FakeRawResponse(() => {}) },
    ],
  ])('uses the timeout it is given for %s too', async (_method, options) => {
    fake = await startFakeFullstory(options);
    const conn = connection();
    conn.apiUrl = fake.url;
    const client = new McpClient(conn, { fetch, clientVersion: '1' });
    await expect(client.callTool('echo', {}, { timeoutMs: 200 })).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      message: `${new URL(fake.url).host} didn't answer in 0.2s.`,
    });
  });

  it('says the host stopped answering when the body stalls', async () => {
    const { client } = await mcpClientAnswering(
      () =>
        new FakeRawResponse(response => {
          response.writeHead(200, { 'Content-Type': 'application/json' });
          response.write('{"jsonrpc"');
        }),
    );
    await expect(client.callTool('echo', {}, { timeoutMs: 200 })).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      message: `${new URL(fake.url).host} stopped answering.`,
    });
  });

  it('reads the body of an HTTP error', async () => {
    fake = await startFakeFullstory({
      mcp: () =>
        new FakeRawResponse(response => {
          response.writeHead(500, { 'Content-Type': 'text/plain' });
          response.write('internal ');
          setTimeout(() => response.end('error'), 20);
        }),
    });
    const conn = connection();
    conn.apiUrl = fake.url;
    await expect(
      new McpClient(conn, { fetch, clientVersion: '1' }).callTool('echo', {}),
    ).rejects.toMatchObject({
      message: 'The Fullstory MCP server failed with HTTP 500. internal error',
    });
  });
});

describe('McpClient session start', () => {
  it.each([
    [-32600, 'Unsupported protocol version: 2025-06-18'],
    [-32601, 'Method not found'],
  ])('reports a %i on initialize as a refused session', async (code, reason) => {
    fake = await startFakeFullstory({
      mcp: request => (request.method === 'initialize' ? new RpcError(code, reason) : {}),
    });
    const conn = connection();
    conn.apiUrl = fake.url;
    await expect(
      new McpClient(conn, { fetch, clientVersion: '1' }).callTool('echo', {}),
    ).rejects.toMatchObject({
      exitCode: ExitCode.Unexpected,
      message: `The Fullstory MCP server refused to start a session: ${reason}.`,
      hint: 'Update the CLI.',
    });
    // No tool call on a session that never opened.
    expect(fake.mcpHeaders).toHaveLength(1);
  });

  it.each(wrongShapes)('says to retry when the initialize reply is %s', async (_name, body) => {
    fake = await startFakeFullstory({
      mcp: request =>
        request.method === 'initialize' ? rawReply(200, 'application/json', body) : {},
    });
    const conn = connection();
    conn.apiUrl = fake.url;
    await expect(
      new McpClient(conn, { fetch, clientVersion: '1' }).callTool('echo', {}),
    ).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      message: 'Fullstory sent a reply the CLI could not read.',
    });
    // The session never opened, so nothing else was sent.
    expect(fake.mcpHeaders).toHaveLength(1);
  });

  it('ends a refused session reason with one period', async () => {
    fake = await startFakeFullstory({
      mcp: request =>
        request.method === 'initialize'
          ? new RpcError(-32600, 'Unsupported protocol version.')
          : {},
    });
    const conn = connection();
    conn.apiUrl = fake.url;
    await expect(
      new McpClient(conn, { fetch, clientVersion: '1' }).callTool('echo', {}),
    ).rejects.toMatchObject({
      message: 'The Fullstory MCP server refused to start a session: Unsupported protocol version.',
    });
  });

  it('reports a refused session without a reason', async () => {
    fake = await startFakeFullstory({
      mcp: request =>
        request.method === 'initialize'
          ? rawReply(200, 'application/json', id =>
              JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32600, message: '  ' } }),
            )
          : {},
    });
    const conn = connection();
    conn.apiUrl = fake.url;
    await expect(
      new McpClient(conn, { fetch, clientVersion: '1' }).callTool('echo', {}),
    ).rejects.toMatchObject({
      exitCode: ExitCode.Unexpected,
      message: 'The Fullstory MCP server refused to start a session.',
      hint: 'Update the CLI.',
    });
  });
});

describe('McpClient errors', () => {
  it('keeps the message of a JSON HTTP error', async () => {
    fake = await startFakeFullstory({
      mcp: () => new FakeHttpError(403, { code: 7, message: 'org o-1 has MCP disabled' }),
    });
    const conn = connection();
    conn.apiUrl = fake.url;
    await expect(
      new McpClient(conn, { fetch, clientVersion: '1' }).callTool('echo', {}),
    ).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      message: "You don't have access to the Fullstory MCP server. org o-1 has MCP disabled",
    });
  });

  it('cuts a long HTTP error body', async () => {
    fake = await startFakeFullstory({
      mcp: () => rawReply(502, 'text/html', () => 'x'.repeat(1000)),
    });
    const conn = connection();
    conn.apiUrl = fake.url;
    await expect(
      new McpClient(conn, { fetch, clientVersion: '1' }).callTool('echo', {}),
    ).rejects.toMatchObject({
      message: `The Fullstory MCP server failed with HTTP 502. ${'x'.repeat(200)}...`,
    });
  });

  // The same wording as a login refresh that gets a 429.
  it.each([
    ['1', 'Try again in 1 second.'],
    ['1.4', 'Try again in 2 seconds.'],
    ['30', 'Try again in 30 seconds.'],
    ['60', 'Try again in 1 minute.'],
    ['7200', 'Try again in 120 minutes.'],
  ])('says when to retry after a 429 with Retry-After %s', async (retryAfter, hint) => {
    fake = await startFakeFullstory({
      mcp: () =>
        new FakeRawResponse(response => {
          response.writeHead(429, { 'Content-Type': 'text/plain', 'Retry-After': retryAfter });
          response.end();
        }),
    });
    const conn = connection();
    conn.apiUrl = fake.url;
    await expect(
      new McpClient(conn, { fetch, clientVersion: '1' }).callTool('echo', {}),
    ).rejects.toMatchObject({ exitCode: ExitCode.Retryable, hint });
  });

  it('names the tool when an error result has no text', async () => {
    const { client } = await mcpClient({ fail: () => ({ content: [], isError: true }) });
    await expect(client.callTool('fail', {})).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
      message: 'fail failed.',
    });
  });

  it('reads only the text parts of a result', async () => {
    const { client } = await mcpClient({
      mixed: () => ({
        content: [
          { type: 'text', text: '{"a":1}' },
          { type: 'image', data: 'aGk=', mimeType: 'image/png', text: 'alt' },
        ],
      }),
    });
    await expect(client.callTool('mixed', {})).resolves.toEqual({
      structured: { a: 1 },
      text: '{"a":1}',
    });
  });

  it('keeps content parts that have no type', async () => {
    const { client } = await mcpClient({ untyped: () => ({ content: [{ text: '{"a":1}' }] }) });
    await expect(client.callTool('untyped', {})).resolves.toEqual({
      structured: { a: 1 },
      text: '{"a":1}',
    });
  });

  it.each([
    'You do not have access to the Fullstory MCP. Contact your Fullstory administrator.',
    'permission denied',
    'You do not have permission to view this segment.',
    'not authorized to read sessions',
    'Tool "x" is not available for org o-1-na1.',
    'insufficient permissions for this org',
    'The request is unauthenticated.',
    'Access denied.',
    'This tool needs a paid Fullstory plan.',
    'This org opted out of AI features.',
    'The token is not valid for this session.',
    "You don't have access to this tool.",
    'Contact your Fullstory administrator.',
  ])('asks a person to act on "%s"', async text => {
    const { client } = await mcpClient({
      fail: () => ({ content: [{ type: 'text', text }], isError: true }),
    });
    await expect(client.callTool('fail', {})).rejects.toMatchObject({ exitCode: ExitCode.Auth });
  });

  it.each([
    'request timed out',
    'context deadline exceeded',
    'service unavailable',
    'The server is busy. Please try again.',
    'Too many requests from this client.',
    'The service is temporarily unavailable.',
  ])('says to retry on "%s"', async text => {
    const { client } = await mcpClient({
      fail: () => ({ content: [{ type: 'text', text }], isError: true }),
    });
    await expect(client.callTool('fail', {})).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      hint: 'Try again in a minute.',
    });
  });

  it.each([
    'invalid filter: unknown field "permissions"',
    'unknown dimension "unavailable_count"',
    'filter on "administrator" must be a boolean',
  ])('keeps a spec error that names a field as invalid spec: "%s"', async text => {
    const { client } = await mcpClient({
      fail: () => ({ content: [{ type: 'text', text }], isError: true }),
    });
    await expect(client.callTool('fail', {})).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
      message: text,
    });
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
  let requests = 0;

  async function restClient(
    route: NonNullable<FakeOptions['route']>,
    kind: 'login' | 'apiKey' = 'login',
  ) {
    requests = 0;
    fake = await startFakeFullstory({
      route: request => {
        requests++;
        return route(request);
      },
    });
    const conn = connection(kind);
    conn.apiUrl = fake.url;
    return { client: new RestClient(conn, { fetch }), conn };
  }

  it('sends Content-Type only with a body', async () => {
    const contentTypes: unknown[] = [];
    const { client } = await restClient(request => {
      contentTypes.push(request.headers['content-type']);
      return { status: 200, body: {} };
    });
    await client.request('GET', '/v3beta/x');
    await client.request('POST', '/v3beta/x', { a: 1 });
    expect(contentTypes).toEqual([undefined, 'application/json']);
  });

  it('sends JSON and returns the parsed body', async () => {
    const { client } = await restClient(request =>
      request.path === '/v3beta/echo' ? { status: 200, body: { got: request.body } } : undefined,
    );
    await expect(client.request('POST', '/v3beta/echo', { a: 1 })).resolves.toEqual({
      got: { a: 1 },
    });
  });

  it('returns undefined for an empty body', async () => {
    const { client } = await restClient(
      () =>
        new FakeRawResponse(response => {
          response.writeHead(204);
          response.end();
        }),
    );
    await expect(client.request('DELETE', '/v3beta/x')).resolves.toBeUndefined();
    // The type says so too, so an adapter has to handle it.
    expectTypeOf(client.request<{ id: string }>).returns.resolves.toEqualTypeOf<
      { id: string } | undefined
    >();
  });

  it('asks for JSON', async () => {
    let accept: string | string[] | undefined;
    const { client } = await restClient(request => {
      accept = request.headers.accept;
      return { status: 200, body: {} };
    });
    await client.request('GET', '/v3beta/x');
    expect(accept).toBe('application/json');
  });

  it('returns undefined for a 2xx body that is only whitespace', async () => {
    const { client } = await restClient(() => rawReply(200, 'application/json', () => '  \n '));
    await expect(client.request('GET', '/v3beta/x')).resolves.toBeUndefined();
  });

  it('says to retry when a 2xx body is not JSON', async () => {
    const { client } = await restClient(() =>
      rawReply(200, 'text/html', () => '<html>proxy</html>'),
    );
    await expect(client.request('GET', '/v3beta/x')).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      message: 'Fullstory sent a reply the CLI could not read.',
    });
  });

  it.each([404, 405, 501])(
    'reports a %i as unavailable with the server message, so MCP can take over',
    async status => {
      const { client } = await restClient(() => ({
        status,
        body: { message: 'metric not found' },
      }));
      const result = client.request('GET', '/v3beta/nope');
      await expect(result).rejects.toBeInstanceOf(BackendUnavailableError);
      await expect(result).rejects.toThrow("GET /v3beta/nope isn't available. metric not found");
    },
  );

  it('maps a 400 to an invalid spec error with the server message', async () => {
    const { client } = await restClient(() => ({ status: 400, body: { message: 'bad measure' } }));
    await expect(client.request('POST', '/v3beta/x', {})).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
      message: 'POST /v3beta/x failed with HTTP 400. bad measure',
    });
  });

  it('reads the message nested under error', async () => {
    const { client } = await restClient(() => ({
      status: 400,
      body: { message: '  ', error: { message: 'bad dimension' } },
    }));
    await expect(client.request('POST', '/v3beta/x', {})).rejects.toMatchObject({
      message: 'POST /v3beta/x failed with HTTP 400. bad dimension',
    });
  });

  it('prefers message over error when the body has both', async () => {
    const { client } = await restClient(() => ({
      status: 400,
      body: { message: 'bad measure', error: 'invalid_argument' },
    }));
    await expect(client.request('POST', '/v3beta/x', {})).rejects.toMatchObject({
      message: 'POST /v3beta/x failed with HTTP 400. bad measure',
    });
  });

  it.each([
    ['blank', { message: '   ' }],
    ['not text', { message: 7 }],
  ])('leaves out a server message that is %s', async (_name, body) => {
    const { client } = await restClient(() => ({ status: 400, body }));
    await expect(client.request('POST', '/v3beta/x', {})).rejects.toMatchObject({
      message: 'POST /v3beta/x failed with HTTP 400.',
    });
  });

  it('maps a 403 to an auth error that names an admin', async () => {
    const { client } = await restClient(() => ({ status: 403, body: {} }));
    await expect(client.request('GET', '/v3beta/x')).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      message: "You don't have access to GET /v3beta/x.",
      hint: 'Ask an admin of the org for access, or use another org.',
    });
  });

  it('refreshes a login once after a 401, then fails with exit 3', async () => {
    const { client, conn } = await restClient(() => ({ status: 401, body: {} }));
    await expect(client.request('POST', '/v3beta/create', { a: 1 })).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      hint: 'Run fullstory login.',
    });
    expect(conn.refreshes).toBe(1);
    expect(requests).toBe(2);
  });

  it('fails at once on a 401 with an API key', async () => {
    const { client, conn } = await restClient(() => ({ status: 401, body: {} }), 'apiKey');
    await expect(client.request('POST', '/v3beta/create', { a: 1 })).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      hint: 'Check FULLSTORY_API_KEY.',
    });
    expect(conn.refreshes).toBe(0);
    expect(requests).toBe(1);
  });

  it('keeps the text of a plain text error', async () => {
    const { client } = await restClient(() =>
      rawReply(400, 'text/plain', () => 'metric id must start with m-'),
    );
    await expect(client.request('GET', '/v3beta/x')).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
      message: 'GET /v3beta/x failed with HTTP 400. metric id must start with m-',
    });
  });

  // Only an object's message or error, a JSON string, or text that isn't JSON says why.
  it.each(['null', '42', 'true', '["route gone"]', '{"code":5}'])(
    'gives no reason for the error body %s',
    async body => {
      const { client } = await restClient(() => rawReply(400, 'application/json', () => body));
      await expect(client.request('GET', '/v3beta/x')).rejects.toMatchObject({
        message: 'GET /v3beta/x failed with HTTP 400.',
      });
    },
  );

  it('cuts a long reason given as a JSON string', async () => {
    const { client } = await restClient(() =>
      rawReply(400, 'application/json', () => JSON.stringify('z'.repeat(300))),
    );
    await expect(client.request('GET', '/v3beta/x')).rejects.toMatchObject({
      message: `GET /v3beta/x failed with HTTP 400. ${'z'.repeat(200)}...`,
    });
  });

  it('reads an error given as a string', async () => {
    const { client } = await restClient(() => ({ status: 400, body: { error: 'bad measure' } }));
    await expect(client.request('POST', '/v3beta/x', {})).rejects.toMatchObject({
      message: 'POST /v3beta/x failed with HTTP 400. bad measure',
    });
  });

  it('cuts a long error body', async () => {
    const { client } = await restClient(() => rawReply(500, 'text/html', () => 'y'.repeat(1000)));
    await expect(client.request('GET', '/v3beta/x')).rejects.toMatchObject({
      message: `GET /v3beta/x failed with HTTP 500. ${'y'.repeat(200)}...`,
    });
  });

  it('lists every problem a v3 route puts in description', async () => {
    const { client } = await restClient(() =>
      rawReply(400, 'application/json', () =>
        JSON.stringify({ message: 'The spec is invalid', description: 'a is missing\nb is wrong' }),
      ),
    );
    await expect(client.request('POST', '/v3beta/x', {})).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
      message:
        'POST /v3beta/x failed with HTTP 400. The spec is invalid:\na is missing\nb is wrong',
    });
  });

  it('keeps the JSON error body on the error, so an adapter can word it', async () => {
    const body = { code: 'invalid_argument', message: 'm', description: 'a is missing' };
    const { client } = await restClient(() => ({ status: 400, body }));
    await expect(client.request('POST', '/v3beta/x', {})).rejects.toMatchObject({
      status: 400,
      body,
    });
  });

  it("keeps a long reason the server wrote in JSON, since it's meant to be read", async () => {
    const reason = `The filter has problems: ${'z'.repeat(300)}`;
    const { client } = await restClient(() =>
      rawReply(400, 'application/json', () => JSON.stringify({ message: reason })),
    );
    await expect(client.request('GET', '/v3beta/x')).rejects.toMatchObject({
      message: `GET /v3beta/x failed with HTTP 400. ${reason}`,
    });
  });

  it.each([
    [422, ExitCode.InvalidSpec],
    [408, ExitCode.Retryable],
    // Other 4xx have no more specific meaning, so they are unexpected.
    [409, ExitCode.Unexpected],
    [410, ExitCode.Unexpected],
    [413, ExitCode.Unexpected],
  ])('maps a %i to exit %i', async (status, exitCode) => {
    const { client } = await restClient(() => ({ status, body: {} }));
    await expect(client.request('GET', '/v3beta/x')).rejects.toMatchObject({
      exitCode,
      message: `GET /v3beta/x failed with HTTP ${status}.`,
    });
  });

  it('uses the timeout it is given', async () => {
    const { client } = await restClient(() => new FakeRawResponse(() => {}));
    await expect(
      client.request('GET', '/v3beta/x', undefined, { timeoutMs: 200 }),
    ).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      message: `${new URL(fake.url).host} didn't answer in 0.2s.`,
    });
  });

  it('says the host stopped answering when the body drops', async () => {
    const { client } = await restClient(
      () =>
        new FakeRawResponse(response => {
          response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '100' });
          response.write('{"a"');
          setTimeout(() => response.socket?.destroy(), 20);
        }),
    );
    await expect(client.request('GET', '/v3beta/x')).rejects.toMatchObject({
      exitCode: ExitCode.Retryable,
      message: `${new URL(fake.url).host} stopped answering.`,
    });
  });
});

// A known difference between the backends. docs/backends.md asks the REST route to match MCP
// before a capability moves.
describe('known difference: an API key with an org', () => {
  it('sends the org as org_id on MCP and sends no org on REST', async () => {
    const mcpArguments: unknown[] = [];
    const restHeaders: Record<string, unknown>[] = [];
    fake = await startFakeFullstory({
      mcp: request => {
        if (request.method === 'tools/call') mcpArguments.push(request.params?.arguments);
        return mcpServer({ echo: () => ({ structuredContent: {} }) })(request);
      },
      route: request => {
        restHeaders.push(request.headers);
        return { status: 200, body: {} };
      },
    });
    const conn = connection('apiKey');
    conn.apiUrl = fake.url;
    conn.org = 'o-2-na1';
    await new McpClient(conn, { fetch, clientVersion: '1' }).callTool('echo', { a: 1 });
    await new RestClient(conn, { fetch }).request('GET', '/v3beta/x');

    expect(mcpArguments).toEqual([{ org_id: 'o-2-na1', a: 1 }]);
    expect(fake.mcpHeaders.at(-1)?.['mcp-param-orgid']).toBeUndefined();
    expect(restHeaders).toHaveLength(1);
    expect(restHeaders[0]?.['mcp-param-orgid']).toBeUndefined();
    expect(JSON.stringify(restHeaders[0])).not.toContain('o-2-na1');
  });
});

describe('parseJson', () => {
  it('keeps 64-bit IDs exact by reading them as strings', () => {
    expect(parseJson('{"device_id":9123456789012345671,"n":12,"x":1.5}')).toEqual({
      device_id: '9123456789012345671',
      n: 12,
      x: 1.5,
    });
  });

  it('keeps a negative integer too big for a number exact', () => {
    expect(parseJson('{"n":-9123456789012345671}')).toEqual({ n: '-9123456789012345671' });
  });
});
