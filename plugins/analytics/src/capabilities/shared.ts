import { asArray, asObject, asString, ExitCode, FullstoryError } from '@fullstory/cli-core';

/** A preset, or a custom range of ISO dates. Preset names follow the v3 REST API. */
export interface TimeRange {
  preset?: string;
  from?: string;
  to?: string;
}

/** v3 preset names, mapped to the names the v1 tools take. */
export const mcpTimeRanges: Record<string, string> = {
  past_24_hours: 'last_24_hours',
  yesterday: 'last_day',
  past_7_days: 'last_7_days',
  past_30_days: 'last_30_days',
  past_90_days: 'last_90_days',
  past_year: 'last_year',
  this_month: 'this_month',
};

/** The presets the v1 tools take, by their v3 names. */
export const timeRangePresets = Object.keys(mcpTimeRanges);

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
  const lines = issues.map(entry => {
    const issue = asObject(entry);
    const path = asString(issue.path);
    const allowed = asArray(issue.allowed).map(String);
    const suggestions = asArray(issue.suggestions).map(String);
    return [
      `${path ? `${path}: ` : ''}${asString(issue.message) ?? asString(issue.code) ?? 'invalid'}`,
      allowed.length > 0 ? `Allowed: ${allowed.join(', ')}.` : '',
      suggestions.length > 0 ? `Did you mean: ${suggestions.join(', ')}?` : '',
    ]
      .filter(Boolean)
      .join(' ');
  });
  return new FullstoryError(
    `Fullstory rejected the spec:\n${lines.map(line => `  ${line}`).join('\n')}`,
    { exitCode: ExitCode.InvalidSpec, hint: 'Fix every problem listed and run it again.' },
  );
}
