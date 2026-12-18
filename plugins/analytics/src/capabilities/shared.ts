import {
  asArray,
  asObject,
  asString,
  ExitCode,
  FullstoryError,
  printable,
  quoted,
  textOf,
} from '@fullstory/cli-core';

/** A preset, or a custom range of ISO dates. Preset names follow the v3 REST API. */
export interface TimeRange {
  preset?: string;
  from?: string;
  to?: string;
}

/** A problem the v2 tools found in a spec. REST reports the same as a 400. */
export interface Issue {
  code?: string;
  path?: string;
  message?: string;
  allowed?: string[];
  suggestions?: string[];
}

/** Every problem in one error, one per line, the way the REST API words them. */
export function invalidSpec(issues: Issue[]): FullstoryError {
  return rejectedSpec(issues.map(issueLine));
}

/** "path: message", with the path left out when there is none or the message starts with it. */
export function issueText(entry: Issue): string {
  const issue = asObject(entry);
  const path = asString(issue.path);
  const message = asString(issue.message) ?? asString(issue.code) ?? 'invalid';
  return path && !startsWithPath(message, path) ? `${path}: ${message}` : message;
}

// True when the message already names the path, not just a longer word that starts the same way.
function startsWithPath(message: string, path: string): boolean {
  return message.startsWith(path) && !/^[\w$]/.test(message.slice(path.length));
}

/** One problem on one line: line breaks and tabs in its text become spaces. */
function issueLine(entry: Issue): string {
  const issue = asObject(entry);
  const allowed = asArray(issue.allowed).map(String);
  const suggestions = asArray(issue.suggestions).map(String);
  return printable(
    [
      issueText(entry),
      allowed.length > 0 ? `Allowed: ${allowed.join(', ')}.` : '',
      suggestions.length > 0 ? `Did you mean: ${suggestions.join(', ')}?` : '',
    ]
      .filter(Boolean)
      .join(' '),
  );
}

function rejectedSpec(lines: string[]): FullstoryError {
  if (lines.length === 0) {
    return new FullstoryError('Fullstory rejected the spec without saying why.', {
      exitCode: ExitCode.InvalidSpec,
      hint: 'Check the spec and run it again.',
    });
  }
  return new FullstoryError(
    `Fullstory rejected the spec:\n${lines.map(line => `  ${line}`).join('\n')}`,
    { exitCode: ExitCode.InvalidSpec, hint: 'Fix every problem listed and run it again.' },
  );
}

/**
 * A REST 400 that lists the spec's problems in `description`, one per line, worded like the
 * same problems from MCP. Any other error stays as it is.
 */
export function restSpecError(error: unknown): unknown {
  if (!(error instanceof FullstoryError) || error.status !== 400) return error;
  const description = textOf(asObject(error.body).description);
  if (!description) return error;
  return rejectedSpec(
    description
      .split('\n')
      .map(line => printable(line).trim())
      .filter(Boolean),
  );
}

/** Values for a message, each quoted so hidden characters show. */
export function quotedList(values: unknown[]): string {
  return values.map(value => quoted(value) ?? String(value)).join(', ');
}

export type SavedKind = 'metric' | 'segment';

/**
 * Runs a lookup of one saved metric or segment. A lookup that finds nothing, or a tool that says
 * so in its own words, gives one error that says how to find the right ID.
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
// v1 tools: "metric not found" from compute_metric, `segment "<id>" not found` from get_segment.
// The server may forward them after a gRPC "rpc error: code = ... desc = " prefix.
function savedLookupError(kind: SavedKind, id: string, error: unknown): unknown {
  if (!(error instanceof FullstoryError)) return error;
  const text = error.message.replace(/^rpc error: code = \w+ desc = /, '');
  if (
    text === `${kind} ${id}: NotFound` ||
    text === `${kind} not found` ||
    text === `${kind} ${JSON.stringify(id)} not found`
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

function notFound(kind: SavedKind, id: string): FullstoryError {
  return new FullstoryError(`No ${kind} ${quoted(id)} in this org.`, {
    exitCode: ExitCode.InvalidSpec,
    hint: `Find one with fullstory analytics ${kind}s list --search <name>.`,
  });
}

/** What the v1 fallback of a get adds, so JSON and text both say what is missing. */
export function unsupported(what: 'spec' | 'filter'): { valid: false; issues: Issue[] } {
  return {
    valid: false,
    issues: [{ code: 'unsupported', message: `This org can't show the ${what} yet.` }],
  };
}
