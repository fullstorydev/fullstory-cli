import { ExitCode, FullstoryError, type Issue, quoted, toolErrorText } from '@fullstory/cli-core';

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
  const text = toolErrorText(error);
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

/** What the v1 fallback of a get adds, so JSON and text both say what is missing. */
export function unsupported(what: 'spec' | 'filter'): { valid: false; issues: Issue[] } {
  return {
    valid: false,
    issues: [{ code: 'unsupported', message: `This org can't show the ${what} yet.` }],
  };
}
