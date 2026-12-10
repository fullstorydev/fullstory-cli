import { ExitCode } from '../exit-codes.ts';
import { FullstoryError, send } from '../http.ts';
import {
  type CallOptions,
  type Connection,
  defaultTimeoutMs,
  httpFailure,
  sendWithRefresh,
  type TransportOptions,
} from './transport.ts';

export const mcpPath = '/mcp/fullstory';
const protocolVersion = '2025-06-18';

/** A tool result. MCP adapters read `structured` first and fall back to `text`. */
export interface McpToolResult {
  /** `structuredContent`, or the text parsed as JSON when the tool only sends text. */
  structured: unknown;
  text: string;
}

/** What an MCP adapter can call. Tests pass a stub. */
export interface McpTransport {
  callTool(
    name: string,
    args: Record<string, unknown>,
    options?: CallOptions,
  ): Promise<McpToolResult>;
}

interface JsonRpcResponse {
  result?: unknown;
  error?: { code?: number; message?: string };
}

interface ToolCallResult {
  content?: Array<{ type?: string; text?: string }>;
  structuredContent?: unknown;
  isError?: boolean;
}

// JSON-RPC: the method or tool doesn't exist, or the arguments are wrong.
const methodNotFound = -32601;
const invalidParams = -32602;

/**
 * A small MCP client over Streamable HTTP, enough for one-shot tool calls. Only the MCP backend
 * knows tool names, so a renamed tool changes one adapter.
 */
export class McpClient implements McpTransport {
  readonly #connection: Connection;
  readonly #options: TransportOptions & { clientVersion: string };
  #initialized: Promise<void> | undefined;
  #sessionId: string | undefined;
  #nextId = 1;

  constructor(connection: Connection, options: TransportOptions & { clientVersion: string }) {
    this.#connection = connection;
    this.#options = options;
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    options: CallOptions = {},
  ): Promise<McpToolResult> {
    await this.#initialize();
    // The org header picks the org. The argument backs it up for servers that read the body.
    const org = this.#connection.org;
    const response = await this.#request(
      'tools/call',
      { name, arguments: org ? { org_id: org, ...args } : args },
      options.timeoutMs ?? defaultTimeoutMs,
    );
    if (response.error) throw rpcFailure(response.error, name);

    const result = (response.result ?? {}) as ToolCallResult;
    const text = (result.content ?? [])
      .map(part => (part.type === undefined || part.type === 'text' ? (part.text ?? '') : ''))
      .join('\n')
      .trim();
    if (result.isError) throw toolFailure(name, text);
    return { structured: result.structuredContent ?? parseJson(text), text };
  }

  #initialize(): Promise<void> {
    this.#initialized ??= (async () => {
      const response = await this.#request(
        'initialize',
        {
          protocolVersion,
          capabilities: {},
          clientInfo: { name: 'fullstory-cli', version: this.#options.clientVersion },
        },
        defaultTimeoutMs,
      );
      if (response.error) throw rpcFailure(response.error, 'initialize');
      await this.#post({ jsonrpc: '2.0', method: 'notifications/initialized' }, defaultTimeoutMs);
    })();
    return this.#initialized;
  }

  async #request(method: string, params: unknown, timeoutMs: number): Promise<JsonRpcResponse> {
    const id = this.#nextId++;
    const reply = await this.#post({ jsonrpc: '2.0', id, method, params }, timeoutMs);
    if (!reply) {
      throw new FullstoryError(`Fullstory sent an empty reply to ${method}.`, {
        exitCode: ExitCode.Retryable,
        hint: 'Retry in a minute.',
      });
    }
    return reply;
  }

  async #post(message: object, timeoutMs: number): Promise<JsonRpcResponse | undefined> {
    const url = `${this.#connection.apiUrl}${mcpPath}`;
    const response = await sendWithRefresh(this.#connection, headers =>
      send(this.#options.fetch, url, {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'MCP-Protocol-Version': protocolVersion,
          ...(this.#sessionId && { 'Mcp-Session-Id': this.#sessionId }),
        },
        body: JSON.stringify(message),
        timeoutMs,
      }),
    );
    if (!response.ok) throw httpFailure(response, 'the Fullstory MCP server');
    this.#sessionId = response.headers.get('mcp-session-id') ?? this.#sessionId;

    const text = await response.text();
    if (!text.trim()) return undefined;
    const contentType = response.headers.get('content-type') ?? '';
    // An event-stream reply carries the JSON-RPC message in its last `data:` line.
    const body = contentType.includes('text/event-stream')
      ? text
          .split('\n')
          .filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trim())
          .filter(Boolean)
          .at(-1)
      : text;
    const parsed = body ? parseJson(body) : undefined;
    if (parsed === undefined) {
      throw new FullstoryError('Fullstory sent a reply the CLI could not read.', {
        exitCode: ExitCode.Retryable,
        hint: 'Retry in a minute. If it keeps happening, update the CLI.',
      });
    }
    return parsed as JsonRpcResponse;
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The org doesn't offer this tool: it doesn't exist, or a flag hides it for the org. */
export class ToolUnavailableError extends FullstoryError {
  override name = 'ToolUnavailableError';
  readonly tool: string;

  constructor(tool: string) {
    super(`This org doesn't offer ${tool} to the CLI.`, {
      exitCode: ExitCode.Auth,
      hint: 'An admin may have turned off AI features for the org. If not, update the CLI.',
    });
    this.tool = tool;
  }
}

/**
 * Runs `primary`, and `fallback` when the org doesn't offer the tool `primary` calls. A hidden
 * tool fails before it runs and isn't metered, so trying it first costs one round trip.
 */
export async function withToolFallback<T>(
  primary: () => Promise<T>,
  fallback: () => Promise<T>,
): Promise<T> {
  try {
    return await primary();
  } catch (error) {
    if (error instanceof ToolUnavailableError) return fallback();
    throw error;
  }
}

function rpcFailure(error: { code?: number; message?: string }, name: string): FullstoryError {
  const message = error.message ?? 'unknown error';
  if (error.code === methodNotFound || /unknown tool|tool not found/i.test(message)) {
    return new ToolUnavailableError(name);
  }
  if (error.code === invalidParams) {
    return new FullstoryError(`Fullstory rejected the request: ${message}`, {
      exitCode: ExitCode.InvalidSpec,
    });
  }
  // Tool handlers report their own failures as JSON-RPC errors with a readable message.
  if (message === 'unspecified error') {
    return new FullstoryError(`Fullstory failed on ${name}.`, {
      exitCode: ExitCode.Unexpected,
      hint: 'Retry. If it keeps failing, report it with the command you ran.',
    });
  }
  return toolFailure(name, message);
}

/** A tool that ran and reported a problem. The message says what; its words say who acts. */
function toolFailure(name: string, text: string): FullstoryError {
  const message = text || `${name} failed.`;
  // A tool behind a flag that is off for the org is rejected with this text.
  if (/tool "[^"]+" is not available for org|do not have access to tool "/i.test(message)) {
    return new ToolUnavailableError(name);
  }
  if (/rate limit|too many requests|quota/i.test(message)) {
    return new FullstoryError(message, {
      exitCode: ExitCode.Retryable,
      hint: 'Retry in a minute.',
    });
  }
  if (
    /permission|not authorized|unauthenticated|access denied|do not have access|don't have access|administrator|not available for org|paid fullstory plan|opted out|access is disabled|not valid for this session/i.test(
      message,
    )
  ) {
    return new FullstoryError(message, { exitCode: ExitCode.Auth });
  }
  if (/timed out|deadline exceeded|unavailable|try again/i.test(message)) {
    return new FullstoryError(message, {
      exitCode: ExitCode.Retryable,
      hint: 'Retry in a minute.',
    });
  }
  return new FullstoryError(message, { exitCode: ExitCode.InvalidSpec });
}

const dataMark = /\^/g;

/**
 * Session data from MCP has every space replaced with `^`, so an agent reading it can tell
 * recorded text from instructions. CLI output is data for scripts, as REST returns it, so the
 * marks come off. A real `^` in the data becomes a space too.
 */
export function removeDataMarks<T>(value: T): T {
  if (typeof value === 'string') return value.replace(dataMark, ' ') as T;
  if (Array.isArray(value)) return value.map(item => removeDataMarks(item)) as T;
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, removeDataMarks(item)]),
    ) as T;
  }
  return value;
}
