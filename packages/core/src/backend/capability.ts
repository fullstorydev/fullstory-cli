import type { McpTransport } from './mcp.ts';
import type { RestTransport } from './rest.ts';

export type BackendName = 'mcp' | 'rest';

export const backendNames: readonly BackendName[] = ['mcp', 'rest'];

/**
 * One thing the CLI can do, like computing a metric, with an adapter per backend.
 *
 * Commands call capabilities, never MCP tools or REST routes. Both adapters return the same
 * `Output`, which is the command's JSON contract. So when a capability moves from MCP to REST,
 * commands, flags and output stay the same.
 */
export interface Capability<Input, Output> {
  /** Stable ID, also used in FULLSTORY_BACKEND. For example `analytics.metrics.compute`. */
  id: string;
  /**
   * The backend that serves this capability for everyone. Switch it to `rest` only when the
   * REST route returns the same output, is metered like the MCP tool, has the same rate limits
   * and accepts login tokens. Until then REST is only used when someone asks for it.
   */
  serves: BackendName;
  /** True when running it twice is harmless. Only these run in compare mode. */
  readOnly: boolean;
  mcp?: (input: Input, mcp: McpTransport) => Promise<Output>;
  rest?: (input: Input, rest: RestTransport) => Promise<Output>;
}

/** Declares a capability and checks that the backend it serves from has an adapter. */
export function defineCapability<Input, Output>(
  capability: Capability<Input, Output>,
): Capability<Input, Output> {
  if (!capability[capability.serves]) {
    throw new Error(`${capability.id} serves from ${capability.serves} but has no adapter for it.`);
  }
  return capability;
}

export function adaptersOf<Input, Output>(capability: Capability<Input, Output>): BackendName[] {
  return backendNames.filter(name => capability[name] !== undefined);
}
