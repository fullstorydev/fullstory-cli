import { ExitCode } from './exit-codes.ts';
import { FullstoryError } from './http.ts';
import { quoted } from './output.ts';

/** A tool's error text, without the gRPC "rpc error: code = ... desc = " prefix it may carry. */
export function toolErrorText(error: FullstoryError): string {
  return error.message.replace(/^rpc error: code = \w+ desc = /, '');
}

export type SavedKind = 'metric' | 'segment';

/**
 * Runs a call that names one saved metric or segment. A lookup that finds nothing, or a tool that
 * says so in its own words, gives one error that says how to find the right ID.
 */
export async function findSaved<T>(
  kind: SavedKind,
  id: string,
  lookup: () => Promise<T | undefined>,
): Promise<T> {
  let found: T | undefined;
  try {
    found = await lookup();
  } catch (error) {
    throw savedLookupError(kind, id, error);
  }
  if (found === undefined) throw notFound(kind, id);
  return found;
}

// The exact words the tools use. v2 tools: "metric <id>: NotFound" and "...: PermissionDenied".
// v1 tools: "metric not found" from compute_metric, `segment "<id>" not found` from get_segment,
// and `unable to find segment "<id>"` (or metric) from the session tools. The ID is quoted as Go
// does, which differs from JSON for some characters, so any quoted ID counts: the tool only looked
// up this one. The server may forward them after a gRPC prefix.
function savedLookupError(kind: SavedKind, id: string, error: unknown): unknown {
  if (!(error instanceof FullstoryError)) return error;
  const text = toolErrorText(error);
  if (
    text === `${kind} ${id}: NotFound` ||
    text === `${kind} not found` ||
    new RegExp(`^${kind} ".*" not found$`, 's').test(text) ||
    new RegExp(`^unable to find ${kind} ".*"$`, 's').test(text)
  ) {
    return notFound(kind, id);
  }
  if (text === `${kind} ${id}: PermissionDenied`) {
    return new FullstoryError(`You don't have access to ${kind} ${quoted(id)}.`, {
      exitCode: ExitCode.Auth,
      hint: 'Ask an admin of the org for access, or use another org.',
    });
  }
  return error;
}

/** A saved metric or segment the org doesn't have. */
export function notFound(kind: SavedKind, id: string): FullstoryError {
  return new FullstoryError(`No ${kind} ${quoted(id)} in this org.`, {
    exitCode: ExitCode.InvalidSpec,
    hint: `Find one with fullstory analytics ${kind}s list --search <name>.`,
  });
}
