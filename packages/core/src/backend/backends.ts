import { isDeepStrictEqual } from 'node:util';
import { EnvVar } from '../env.ts';
import { ExitCode } from '../exit-codes.ts';
import { FullstoryError } from '../http.ts';
import { adaptersOf, type BackendName, backendNames, type Capability } from './capability.ts';
import type { McpTransport } from './mcp.ts';
import type { RestTransport } from './rest.ts';
import { BackendUnavailableError } from './transport.ts';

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
 * Parses FULLSTORY_BACKEND: `rest`, `mcp`, `analytics.metrics.compute=rest`, or a comma list
 * like `rest,sessions.list=mcp`. It's for trying a backend before it serves everyone.
 */
export function parseBackendSelection(value: string | undefined): BackendSelection {
  let all: BackendName | undefined;
  const byCapability = new Map<string, BackendName>();
  for (const part of (value ?? '').split(',').map(entry => entry.trim())) {
    if (!part) continue;
    const [id, backend] = part.includes('=') ? part.split('=', 2) : [undefined, part];
    if (!backend || !isBackendName(backend) || id === '') {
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

export interface BackendsOptions {
  transports: { mcp: McpTransport; rest: RestTransport };
  env: Env;
  /** Debug output, for example oclif's `this.debug`. */
  log?: (message: string) => void;
  /** Where compare mode reports differences. Defaults to stderr. */
  report?: (message: string) => void;
}

/**
 * Runs capabilities on the right backend.
 *
 * - By default a capability runs where it `serves`.
 * - When it serves from REST and the route isn't there (404, 405, 501), it falls back to MCP.
 *   Nothing ran, so this is safe even for commands that create things.
 * - FULLSTORY_BACKEND forces a backend, with no fallback, so errors stay visible while testing.
 * - FULLSTORY_BACKEND_COMPARE=1 also runs read-only capabilities on the other backend and
 *   reports any difference on stderr. The output and exit code come from the serving backend.
 *   It calls Fullstory twice, so it's for checking a capability before it moves.
 */
export class Backends {
  readonly #options: BackendsOptions;
  readonly #selection: BackendSelection;
  readonly #compare: boolean;

  constructor(options: BackendsOptions) {
    this.#options = options;
    this.#selection = parseBackendSelection(options.env[EnvVar.Backend]);
    this.#compare = ['1', 'true'].includes(options.env[EnvVar.BackendCompare] ?? '');
  }

  async run<Input, Output>(capability: Capability<Input, Output>, input: Input): Promise<Output> {
    const forced = this.#forcedBackend(capability);
    if (forced) return this.#runOn(capability, forced, input);

    let output: Output;
    let servedBy = capability.serves;
    try {
      output = await this.#runOn(capability, servedBy, input);
    } catch (error) {
      if (!(error instanceof BackendUnavailableError) || servedBy !== 'rest' || !capability.mcp) {
        throw error;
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
      return capability.rest(input, this.#options.transports.rest);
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
    const report = this.#options.report ?? (message => process.stderr.write(`${message}\n`));
    if (!capability[other]) return;
    try {
      const otherOutput = await this.#runOn(capability, other, input);
      if (isDeepStrictEqual(output, otherOutput)) {
        report(`compare ${capability.id}: ${servedBy} and ${other} match.`);
        return;
      }
      report(
        `compare ${capability.id}: ${servedBy} and ${other} differ.\n` +
          `${servedBy}: ${JSON.stringify(output)}\n${other}: ${JSON.stringify(otherOutput)}`,
      );
    } catch (error) {
      report(`compare ${capability.id}: ${other} failed: ${(error as Error).message}`);
    }
  }
}
