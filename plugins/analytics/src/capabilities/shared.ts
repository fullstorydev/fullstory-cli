import {
  asArray,
  asNumber,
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

// MCP preset names differ from REST. The CLI takes the REST names.
export const mcpTimeRanges: Record<TimeRange['preset'] & string, string> = {
  today: 'today',
  past_24_hours: 'last_24_hours',
  yesterday: 'yesterday',
  past_7_days: 'last_7_days',
  past_30_days: 'last_30_days',
  past_90_days: 'last_90_days',
  past_year: 'last_year',
  this_month: 'this_month',
};

/** The presets the CLI takes, by their REST names. */
export const timeRangePresets = Object.keys(mcpTimeRanges);

/** A problem the v2 tools found in a spec. REST reports the same as a 400. */
export interface Issue {
  code?: string;
  path?: string;
  message?: string;
  allowed?: string[];
  /** How many allowed values were cut from `allowed`. */
  allowed_omitted?: number;
  suggestions?: string[];
}

/** What a v2 tool checked: a metric spec, or a segment filter. */
export type SpecKind = 'metric' | 'segment';

// The v2 tools name paths in the request they take: a metric split into definition and query, a
// filter inside a segment definition. The files the CLI reads hold the spec flat, or the filter
// alone, so REST and the CLI drop the prefix.
const toolPrefixes: Record<SpecKind, string[]> = {
  metric: ['definition.', 'query.'],
  segment: ['definition.filter.'],
};

/** A v2 tool's issues, with each path naming a field of the file the CLI reads, as REST names it. */
export function toolIssues(kind: SpecKind, issues: unknown): Issue[] {
  return asArray(issues).map(entry => {
    const { path, ...issue } = asObject(entry) as Issue;
    const filePath = typeof path === 'string' ? pathInFile(kind, path) : path;
    return filePath === undefined ? issue : { ...issue, path: filePath };
  });
}

function pathInFile(kind: SpecKind, path: string): string | undefined {
  // The whole filter is the whole file.
  if (kind === 'segment' && path === 'definition.filter') return undefined;
  const prefix = toolPrefixes[kind].find(start => path.startsWith(start));
  return prefix ? path.slice(prefix.length) : path;
}

/** Every problem a v2 tool found, in one error, one per line, the way the REST API words them. */
export function invalidSpec(kind: SpecKind, issues: unknown): FullstoryError {
  return rejectedSpec(kind, toolIssues(kind, issues).map(issueLine));
}

/** "path: message", with the path left out when there is none or the message starts with it. */
export function issueText(entry: Issue): string {
  const issue = asObject(entry);
  const message = asString(issue.message) ?? asString(issue.code) ?? 'invalid';
  return withPath(asString(issue.path), message);
}

// MCP issues and REST lines both go through here, so the two backends print the same line.
function withPath(path: string | undefined, message: string): string {
  return path && !startsWithPath(message, path) ? `${path}: ${message}` : message;
}

// A REST line is "path: message" when the part before the first ": " is one word.
function restLine(line: string): string {
  const match = /^(\S+): (.*)$/s.exec(line);
  return match ? withPath(match[1], match[2] as string) : line;
}

// True when the message already names the path, not just a longer word that starts the same way.
function startsWithPath(message: string, path: string): boolean {
  return message.startsWith(path) && !/^[\w$]/.test(message.slice(path.length));
}

/** One problem on one line: line breaks and tabs in its text become spaces. */
function issueLine(entry: Issue): string {
  const issue = asObject(entry);
  const allowed = asArray(issue.allowed).map(String);
  const omitted = asNumber(issue.allowed_omitted) ?? 0;
  const suggestions = asArray(issue.suggestions).map(String);
  return printable(
    [
      issueText(entry),
      allowed.length > 0
        ? `Allowed: ${allowed.join(', ')}${omitted > 0 ? `, and ${omitted} more` : ''}.`
        : '',
      suggestions.length > 0 ? `Did you mean: ${suggestions.join(', ')}?` : '',
    ]
      .filter(Boolean)
      .join(' '),
  );
}

function rejectedSpec(kind: SpecKind, lines: string[]): FullstoryError {
  const what = kind === 'segment' ? 'filter' : 'spec';
  if (lines.length === 0) {
    return new FullstoryError(`Fullstory rejected the ${what} without saying why.`, {
      exitCode: ExitCode.InvalidSpec,
      hint: `Check the ${what} and run it again.`,
    });
  }
  return new FullstoryError(
    `Fullstory rejected the ${what}:\n${lines.map(line => `  ${line}`).join('\n')}`,
    { exitCode: ExitCode.InvalidSpec, hint: 'Fix every problem listed and run it again.' },
  );
}

/**
 * A REST 400 that lists a metric spec's problems in `description`, one per line, worded like the
 * same problems from MCP. Any other error stays as it is.
 */
export function restSpecError(error: unknown): unknown {
  if (!(error instanceof FullstoryError) || error.status !== 400) return error;
  const description = textOf(asObject(error.body).description);
  if (!description) return error;
  return rejectedSpec(
    'metric',
    description
      .split('\n')
      .map(line => restLine(printable(line).trim()))
      .filter(Boolean),
  );
}

/**
 * Runs a list call with a --search pattern. A pattern the server can't compile is a usage error;
 * any other error stays as it is.
 */
export async function withSearch<T>(
  search: string | undefined,
  list: () => Promise<T>,
): Promise<T> {
  try {
    return await list();
  } catch (error) {
    throw badSearchError(search, error);
  }
}

// The list tools say `invalid regex "<pattern>"`, quoted as Go does, which differs from JSON for
// some characters. --search is the only pattern sent, so any such text is about it. The server
// may forward it after a gRPC prefix.
function badSearchError(search: string | undefined, error: unknown): unknown {
  if (search === undefined || !(error instanceof FullstoryError)) return error;
  const text = error.message.replace(/^rpc error: code = \w+ desc = /, '');
  if (!/^invalid regex ".*"$/s.test(text)) return error;
  return new FullstoryError(`--search ${quoted(search)} isn't a valid regular expression.`, {
    exitCode: ExitCode.Usage,
    hint: 'Escape special characters with a backslash.',
  });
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
// v1 tools: "metric not found" from compute_metric, `segment "<id>" not found` from get_segment
// (the ID quoted as Go does, which differs from JSON for some characters, so any quoted ID counts:
// the tool only looked up this one).
// The server may forward them after a gRPC "rpc error: code = ... desc = " prefix.
function savedLookupError(kind: SavedKind, id: string, error: unknown): unknown {
  if (!(error instanceof FullstoryError)) return error;
  const text = error.message.replace(/^rpc error: code = \w+ desc = /, '');
  if (
    text === `${kind} ${id}: NotFound` ||
    text === `${kind} not found` ||
    new RegExp(`^${kind} ".*" not found$`, 's').test(text)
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
