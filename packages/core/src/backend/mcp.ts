import { ExitCode } from '../exit-codes.ts';
import { FullstoryError, parseJson, readText, send, textOf } from '../http.ts';
import {
  type CallOptions,
  type Connection,
  defaultTimeoutMs,
  errorDetailOf,
  httpFailure,
  isRecord,
  sendWithRefresh,
  type TransportOptions,
  unreadableReply,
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
  /**
   * An agent reads the output, so session data keeps the marks MCP puts in it (see
   * `removeDataMarks`) and the agent can tell recorded text from instructions.
   */
  readonly keepDataMarks?: boolean;
  callTool(
    name: string,
    args: Record<string, unknown>,
    options?: CallOptions,
  ): Promise<McpToolResult>;
}

interface JsonRpcError {
  code?: unknown;
  message?: unknown;
}

interface JsonRpcResponse {
  result?: unknown;
  error?: JsonRpcError;
}

interface ToolCallResult {
  content?: unknown;
  structuredContent?: unknown;
  isError?: unknown;
}

// JSON-RPC: the method or tool doesn't exist, or the arguments are wrong.
const methodNotFound = -32601;
const invalidParams = -32602;

/** What `McpClient` needs besides the connection. */
export interface McpClientOptions extends TransportOptions {
  clientVersion: string;
  /** Set when an agent reads the output. */
  keepDataMarks?: boolean;
}

/**
 * A small MCP client over Streamable HTTP, enough for one-shot tool calls. Only the MCP backend
 * knows tool names, so a renamed tool changes one adapter.
 */
export class McpClient implements McpTransport {
  readonly #connection: Connection;
  readonly #options: McpClientOptions;
  readonly keepDataMarks: boolean;
  #initialized: Promise<void> | undefined;
  #sessionId: string | undefined;
  #nextId = 1;

  constructor(connection: Connection, options: McpClientOptions) {
    this.#connection = connection;
    this.#options = options;
    this.keepDataMarks = options.keepDataMarks ?? false;
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    options: CallOptions = {},
  ): Promise<McpToolResult> {
    const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
    await this.#initialize(timeoutMs);
    // For a login the org header picks the org. org_id carries it for an API key and backs up the header.
    const org = this.#connection.org;
    const response = await this.#request(
      'tools/call',
      { name, arguments: org ? { org_id: org, ...args } : args },
      timeoutMs,
    );
    if (response.error) throw rpcFailure(response.error, name);

    const result = (response.result ?? {}) as ToolCallResult;
    const text = textParts(result.content).join('\n').trim();
    if (result.isError === true) throw toolFailure(name, text);
    return { structured: result.structuredContent ?? parseJson(text), text };
  }

  // Each handshake request gets the first call's timeout.
  #initialize(timeoutMs: number): Promise<void> {
    this.#initialized ??= (async () => {
      const response = await this.#request(
        'initialize',
        {
          protocolVersion,
          capabilities: {},
          clientInfo: { name: 'fullstory-cli', version: this.#options.clientVersion },
        },
        timeoutMs,
      );
      // The CLI only sends a valid initialize, so any error means the two sides don't agree.
      if (response.error) throw refusedSession(response.error);
      await this.#post({ jsonrpc: '2.0', method: 'notifications/initialized' }, timeoutMs);
    })();
    return this.#initialized;
  }

  async #request(method: string, params: unknown, timeoutMs: number): Promise<JsonRpcResponse> {
    const id = this.#nextId++;
    const reply = await this.#post({ jsonrpc: '2.0', id, method, params }, timeoutMs);
    if (reply === undefined) {
      throw new FullstoryError(`Fullstory sent an empty reply to ${method}.`, {
        exitCode: ExitCode.Retryable,
        hint: 'Try again in a minute.',
      });
    }
    // JSON that isn't a JSON-RPC response, say from a proxy, must not pass as an empty result.
    if (!isRecord(reply)) throw unreadableReply();
    const { error, result } = reply;
    if (error != null && !isRecord(error)) throw unreadableReply();
    if (!isRecord(error) && !isRecord(result)) throw unreadableReply();
    return reply as JsonRpcResponse;
  }

  /** The parsed reply, or undefined when there is none, as for a notification. */
  async #post(message: object, timeoutMs: number): Promise<unknown> {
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
    // Read the body on failure too: it holds the reason.
    const text = await readText(response);
    if (!response.ok) {
      throw httpFailure(response, {
        what: 'the Fullstory MCP server',
        credential: this.#connection.credential.kind,
        detail: errorDetailOf(text),
        // Bad tool arguments come back as JSON-RPC errors. A 400 means the CLI broke the
        // protocol, for example with an expired session, so the user's input isn't at fault.
        ...(response.status === 400 && { exitCode: ExitCode.Unexpected }),
      });
    }
    this.#sessionId = response.headers.get('mcp-session-id') ?? this.#sessionId;

    if (!text.trim()) return undefined;
    const contentType = response.headers.get('content-type') ?? '';
    const body = contentType.includes('text/event-stream') ? lastEventData(text) : text;
    const parsed = body ? parseJson(body) : undefined;
    if (parsed === undefined) throw unreadableReply();
    return parsed;
  }
}

/**
 * The text of each text part. A part with no type counts as text. Content that isn't a list of
 * parts, or text that isn't a string, is a reply the CLI can't read.
 */
function textParts(content: unknown): string[] {
  if (content === undefined) return [];
  if (!Array.isArray(content) || !content.every(isRecord)) throw unreadableReply();
  return content.map(part => {
    if (part.type !== undefined && part.type !== 'text') return '';
    if (part.text === undefined) return '';
    if (typeof part.text !== 'string') throw unreadableReply();
    return part.text;
  });
}

/** The data of the last event in an event stream. An event's `data:` lines join with newlines. */
function lastEventData(text: string): string | undefined {
  return text
    .split(/\r?\n\r?\n/)
    .map(event =>
      event
        .split(/\r?\n/)
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).replace(/^ /, ''))
        .join('\n'),
    )
    .filter(data => data.trim())
    .at(-1);
}

function refusedSession(error: JsonRpcError): FullstoryError {
  const reason = textOf(error.message)?.replace(/\.$/, '');
  return new FullstoryError(
    reason
      ? `The Fullstory MCP server refused to start a session: ${reason}.`
      : 'The Fullstory MCP server refused to start a session.',
    { exitCode: ExitCode.Unexpected, hint: 'Update the CLI.' },
  );
}

/** The org doesn't offer this tool: it doesn't exist, or it isn't on for the org yet. */
export class ToolUnavailableError extends FullstoryError {
  override name = 'ToolUnavailableError';
  readonly tool: string;

  constructor(tool: string) {
    // An org that turned AI features off, or a tool not yet on for the org, has no such tool.
    super(`This org doesn't offer ${tool} to the CLI.`, {
      exitCode: ExitCode.Auth,
      hint: 'An admin may have turned off AI features for the org. If not, update the CLI.',
    });
    this.tool = tool;
  }
}

/**
 * Runs `primary`, and `fallback` when the org doesn't offer the tool `primary` calls. A tool that
 * isn't offered fails before it runs, so trying it first costs one round trip.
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

function rpcFailure(error: JsonRpcError, name: string): FullstoryError {
  const message = textOf(error.message);
  if (error.code === methodNotFound || (message && /unknown tool|tool not found/i.test(message))) {
    return new ToolUnavailableError(name);
  }
  if (error.code === invalidParams) {
    return new FullstoryError(
      message ? `Fullstory rejected the request: ${message}` : 'Fullstory rejected the request.',
      { exitCode: ExitCode.InvalidSpec },
    );
  }
  // Tool handlers report their own failures as JSON-RPC errors with a readable message.
  if (message === undefined || message === 'unspecified error') {
    return new FullstoryError(`Fullstory failed on ${name}.`, {
      exitCode: ExitCode.Unexpected,
      hint: 'Try again. If it keeps failing, report it with the command you ran.',
    });
  }
  return toolFailure(name, message);
}

/**
 * A tool that ran and reported a problem. The message says what; its words say who acts. Match
 * phrases, not single words, so a spec error that names a field like `permissions` stays exit 4.
 */
function toolFailure(name: string, text: string): FullstoryError {
  const message = text || `${name} failed.`;
  // A tool the org can't use is rejected with this text.
  if (/tool "[^"]+" is not available for org|do not have access to tool "/i.test(message)) {
    return new ToolUnavailableError(name);
  }
  if (/rate limit|too many requests|quota/i.test(message)) {
    return new FullstoryError(message, {
      exitCode: ExitCode.Retryable,
      hint: 'Try again in a minute.',
    });
  }
  if (
    /permission denied|(?:do not|don't|does not|doesn't) have (?:the )?permission|insufficient permission|not authorized|\bunauthenticated\b|access denied|(?:do not|don't) have access|contact your (?:fullstory )?administrator|not available for org|paid fullstory plan|opted out|access is disabled|not valid for this session/i.test(
      message,
    )
  ) {
    return new FullstoryError(message, { exitCode: ExitCode.Auth });
  }
  if (
    /timed out|deadline exceeded|service unavailable|temporarily unavailable|try again/i.test(
      message,
    )
  ) {
    return new FullstoryError(message, {
      exitCode: ExitCode.Retryable,
      hint: 'Try again in a minute.',
    });
  }
  return new FullstoryError(message, { exitCode: ExitCode.InvalidSpec });
}

const dataMark = /\^/g;

/**
 * Some session data from MCP has every space replaced with `^`, so an agent reading it can tell
 * recorded text from instructions. Output for scripts is plain data, as REST returns it, so the
 * marks come off unless an agent reads it (`McpTransport.keepDataMarks`). A real `^` in the data
 * becomes a space too.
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
