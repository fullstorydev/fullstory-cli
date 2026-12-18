import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { EnvVar } from '../env.ts';
import { ExitCode } from '../exit-codes.ts';
import { FullstoryError } from '../http.ts';
import { isTrue, printable, quoted } from '../output.ts';
import { adaptersOf, type BackendName, backendNames, type Capability } from './capability.ts';
import type { McpTransport } from './mcp.ts';
import type { RestTransport } from './rest.ts';
import { BackendUnavailableError, isRecord } from './transport.ts';

type Env = Readonly<Record<string, string | undefined>>;

/** What FULLSTORY_BACKEND asks for: one backend for everything, per capability, or both. */
export interface BackendSelection {
  all: BackendName | undefined;
  byCapability: ReadonlyMap<string, BackendName>;
}

function isBackendName(value: string): value is BackendName {
  return (backendNames as readonly string[]).includes(value);
}

/**
 * Parses FULLSTORY_BACKEND: `rest`, `mcp`, `analytics.metrics.compute-spec=rest`, or a comma list
 * like `rest,sessions.list=mcp`. It's for trying a backend before it serves everyone.
 */
export function parseBackendSelection(value: string | undefined): BackendSelection {
  let all: BackendName | undefined;
  const byCapability = new Map<string, BackendName>();
  for (const part of (value ?? '').split(',').map(entry => entry.trim())) {
    if (!part) continue;
    const pieces = part.split('=');
    const [id, backend] = pieces.length === 1 ? [undefined, part] : pieces;
    if (pieces.length > 2 || !backend || !isBackendName(backend) || id === '') {
      throw new FullstoryError(`${EnvVar.Backend} has an unknown entry: "${part}".`, {
        exitCode: ExitCode.Usage,
        hint: 'Use mcp, rest, or <capability>=mcp|rest, separated by commas.',
      });
    }
    if (id) byCapability.set(id, backend);
    else all = backend;
  }
  return { all, byCapability };
}

/**
 * True when core runs from a repo checkout: its `src` sits next to `dist`. The published package
 * ships only `dist`.
 */
export function runsFromRepoCheckout(moduleUrl: string): boolean {
  return existsSync(fileURLToPath(new URL('../../src', moduleUrl)));
}

let coreInRepoCheckout: boolean | undefined;

/** Whether this core runs from a repo checkout, checked once. */
function coreRunsFromRepoCheckout(): boolean {
  coreInRepoCheckout ??= runsFromRepoCheckout(import.meta.url);
  return coreInRepoCheckout;
}

export interface BackendsOptions {
  transports: { mcp: McpTransport; rest: RestTransport };
  env: Env;
  /** Debug output, for example oclif's `this.debug`. */
  log?: (message: string) => void;
  /** Where compare mode reports, one unwrapped line each. Defaults to stderr. */
  report?: (message: string) => void;
  /**
   * Whether FULLSTORY_BACKEND and FULLSTORY_BACKEND_COMPARE apply. They are for people working on
   * the CLI, so by default only a repo checkout reads them.
   */
  repoCheckout?: boolean;
}

/**
 * Runs capabilities on the right backend.
 *
 * - By default a capability runs where it `serves`.
 * - When it serves from REST, finds no route (404, 405, 501) and the adapter sent no other request,
 *   it falls back to MCP. Nothing ran, so this is safe even for commands that create things. After
 *   more than one request it's an error: another one may have changed something.
 * - FULLSTORY_BACKEND forces a backend, with no fallback, so errors stay visible while testing.
 * - With no fallback, a REST 404 is bad input (exit 4): it can mean the thing asked for is missing.
 * - FULLSTORY_BACKEND_COMPARE=1 (or `true`, `yes`) also runs read-only capabilities on the other
 *   backend after a successful run, and reports a match, the first difference or a failure on
 *   stderr. The output and exit code come from the normal run, as without compare mode. It adds a
 *   call to Fullstory, so it's for checking a capability before it moves.
 * - Both variables only work from a repo checkout. The published CLI ignores them.
 */
export class Backends {
  readonly #options: BackendsOptions;
  readonly #selection: BackendSelection;
  readonly #compare: boolean;

  constructor(options: BackendsOptions) {
    this.#options = options;
    const { env } = options;
    if (!(options.repoCheckout ?? coreRunsFromRepoCheckout())) {
      if (env[EnvVar.Backend] || env[EnvVar.BackendCompare]) {
        options.log?.(
          `${EnvVar.Backend} and ${EnvVar.BackendCompare} only work from a repo checkout, so they are ignored.`,
        );
      }
      this.#selection = { all: undefined, byCapability: new Map() };
      this.#compare = false;
      return;
    }
    this.#selection = parseBackendSelection(env[EnvVar.Backend]);
    this.#compare = isTrue(env[EnvVar.BackendCompare]);
  }

  async run<Input, Output>(capability: Capability<Input, Output>, input: Input): Promise<Output> {
    const forced = this.#forcedBackend(capability);
    let servedBy = forced ?? capability.serves;
    let output: Output;
    try {
      output = await this.#runOn(capability, servedBy, input);
    } catch (error) {
      const fallback =
        !forced &&
        error instanceof BackendUnavailableError &&
        servedBy === 'rest' &&
        capability.mcp !== undefined;
      if (!fallback) {
        throw error instanceof BackendUnavailableError ? error.withoutFallback : error;
      }
      this.#options.log?.(`${capability.id}: REST isn't available here, using MCP.`);
      servedBy = 'mcp';
      output = await this.#runOn(capability, servedBy, input);
    }

    if (this.#compare && capability.readOnly)
      await this.#compareWith(capability, servedBy, input, output);
    return output;
  }

  #forcedBackend<Input, Output>(capability: Capability<Input, Output>): BackendName | undefined {
    const perCapability = this.#selection.byCapability.get(capability.id);
    if (perCapability && !capability[perCapability]) {
      throw new FullstoryError(`${capability.id} can't run on ${perCapability} yet.`, {
        exitCode: ExitCode.Usage,
        hint: `It runs on: ${adaptersOf(capability).join(', ')}. Change ${EnvVar.Backend}.`,
      });
    }
    if (perCapability) return perCapability;
    // A global choice only applies where the capability has that adapter.
    const all = this.#selection.all;
    return all && capability[all] ? all : undefined;
  }

  async #runOn<Input, Output>(
    capability: Capability<Input, Output>,
    backend: BackendName,
    input: Input,
  ): Promise<Output> {
    this.#options.log?.(`${capability.id}: running on ${backend}.`);
    if (backend === 'mcp' && capability.mcp)
      return capability.mcp(input, this.#options.transports.mcp);
    if (backend === 'rest' && capability.rest) {
      const counted = countRequests(this.#options.transports.rest);
      try {
        return await capability.rest(input, counted.transport);
      } catch (error) {
        // After another request, MCP could repeat what that one did (a create, say).
        if (counted.requests() > 1 && error instanceof BackendUnavailableError) {
          throw withoutFallback(error);
        }
        throw error;
      } finally {
        counted.close();
      }
    }
    throw new FullstoryError(`${capability.id} has no ${backend} adapter.`, {
      exitCode: ExitCode.Unexpected,
    });
  }

  async #compareWith<Input, Output>(
    capability: Capability<Input, Output>,
    servedBy: BackendName,
    input: Input,
    output: Output,
  ): Promise<void> {
    const other: BackendName = servedBy === 'mcp' ? 'rest' : 'mcp';
    const write = this.#options.report ?? (message => process.stderr.write(`${message}\n`));
    // Server text and output keys can hold newlines or terminal escape codes.
    const report = (message: string) => write(printable(message));
    if (!capability[other]) return;
    try {
      const otherOutput = await this.#runOn(capability, other, input);
      const difference = firstDifference(printed(output), printed(otherOutput));
      if (!difference) {
        report(`compare ${capability.id}: ${servedBy} and ${other} match.`);
        return;
      }
      // One line, with values cut short: outputs can hold user data and be large.
      report(
        `compare ${capability.id}: ${servedBy} and ${other} differ at ${cut(difference.path)} ` +
          `(${servedBy}: ${shown(difference.left)}, ${other}: ${shown(difference.right)}).`,
      );
    } catch (error) {
      // Compare has no fallback, so report what the command would have.
      const failure = error instanceof BackendUnavailableError ? error.withoutFallback : error;
      report(`compare ${capability.id}: ${other} failed: ${(failure as Error).message}`);
    }
  }
}

/** The output as the command prints it, so a key set to undefined counts as missing. */
function printed(value: unknown): unknown {
  const text = JSON.stringify(value);
  return text === undefined ? undefined : JSON.parse(text);
}

const plainKey = /^[A-Za-z_$][\w$]*$/;

interface Difference {
  path: string;
  left: unknown;
  right: unknown;
}

/**
 * The first place two outputs differ, as a path like `$.rows[1].name`, or undefined. A key that
 * isn't a plain name shows quoted, like `$["a b"]`.
 */
function firstDifference(left: unknown, right: unknown, path = '$'): Difference | undefined {
  if (isDeepStrictEqual(left, right)) return undefined;
  if (Array.isArray(left) && Array.isArray(right)) {
    for (let index = 0; index < Math.max(left.length, right.length); index++) {
      const found = firstDifference(left[index], right[index], `${path}[${index}]`);
      if (found) return found;
    }
  } else if (isRecord(left) && isRecord(right)) {
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
      const step = plainKey.test(key) ? `.${key}` : `[${quoted(key)}]`;
      const found = firstDifference(left[key], right[key], `${path}${step}`);
      if (found) return found;
    }
  }
  return { path, left, right };
}

/**
 * The REST transport for one run, and how many requests the adapter has sent through it. Once
 * closed, it refuses new requests: MCP may have taken over, so a late one could repeat its work.
 */
function countRequests(rest: RestTransport): {
  transport: RestTransport;
  requests: () => number;
  close: () => void;
} {
  let requests = 0;
  let closed = false;
  return {
    transport: {
      async request<T>(...args: Parameters<RestTransport['request']>): Promise<T | undefined> {
        if (closed) {
          throw new FullstoryError(`${args[0]} ${args[1]} started after its capability finished.`, {
            exitCode: ExitCode.Unexpected,
          });
        }
        requests += 1;
        return rest.request<T>(...args);
      },
    },
    requests: () => requests,
    close: () => {
      closed = true;
    },
  };
}

/** The error to report when no other backend may take over. */
function withoutFallback(error: BackendUnavailableError): FullstoryError {
  const failure = error.withoutFallback;
  if (!(failure instanceof BackendUnavailableError)) return failure;
  // The same report, as an error that run() doesn't fall back on.
  return new FullstoryError(failure.message, {
    exitCode: failure.exitCode,
    ...(failure.hint !== undefined && { hint: failure.hint }),
    ...(failure.status !== undefined && { status: failure.status }),
  });
}

const maxShownLength = 200;

/** One escape (a surrogate pair counts as one) or one character, so a cut never splits either. */
const shownUnit = /\\ud[89ab][0-9a-f]{2}\\ud[c-f][0-9a-f]{2}|\\u[0-9a-f]{4}|\\.|[\s\S]/giu;

function shown(value: unknown): string {
  return cut(quoted(value) ?? String(value));
}

/** The text, cut short when long. */
function cut(text: string): string {
  if (text.length <= maxShownLength) return text;
  let kept = '';
  for (const unit of text.match(shownUnit) ?? []) {
    if (kept.length + unit.length > maxShownLength) break;
    kept += unit;
  }
  return `${kept}...`;
}
