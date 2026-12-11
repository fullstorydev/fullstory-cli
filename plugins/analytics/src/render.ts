import { formatTable, printable } from '@fullstory/cli-core';
import type { MetricComputation, MetricDetails, MetricList } from './capabilities/metrics.ts';
import type { SegmentDetails, SegmentList } from './capabilities/segments.ts';
import { type Issue, issueText } from './capabilities/shared.ts';

type Row = MetricComputation['result']['rows'][number];

const large = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
const small = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 4 });

/** A value for text output. Under 1, significant digits, so a small value never reads as 0. */
const number = {
  format: (value: number): string =>
    Math.abs(value) < 1 ? small.format(value) : large.format(value),
};

export function renderComputation(computation: MetricComputation): string {
  const { result } = computation;
  const labels = new Map(result.measures.map(measure => [measure.id, measure.label ?? measure.id]));
  const totals = result.totals.map(total => {
    const compared =
      total.compare_value === undefined ? '' : ` (compared: ${number.format(total.compare_value)})`;
    const measure = labels.get(total.measure) ?? total.measure;
    const label = printable(
      total.segment === undefined ? measure : `${measure} (${total.segment})`,
    );
    return `Total ${label}: ${number.format(total.value)}${compared}`;
  });
  // The server shows a value it can't compute, such as a ratio over nothing, as 0.
  const undefinedNote =
    computation.undefined_values.length === 0
      ? []
      : [printable(`Undefined, shown as 0: ${computation.undefined_values.join(', ')}`)];
  if (result.rows.length === 0) return ['No rows.', ...totals, ...undefinedNote].join('\n');
  const hasSegments = result.rows.some(row => row.segment !== undefined);
  // A partial bucket, such as today, isn't over yet, so its value can still change.
  const hasDates = result.rows.some(row => row.from !== undefined || row.partial);
  const hasGroups = result.rows.some(row => row.groups.length > 0);
  const hasCompare = result.rows.some(row => row.compare_value !== undefined);
  const multipleMeasures = result.measures.length > 1;

  const table = formatTable(result.rows, [
    ...(hasSegments ? [{ header: 'Segment', value: (row: Row) => row.segment }] : []),
    ...(multipleMeasures
      ? [{ header: 'Measure', value: (row: Row) => labels.get(row.measure) }]
      : []),
    ...(hasDates
      ? [
          {
            header: 'From',
            value: (row: Row) =>
              row.partial ? `${period(row.from) ?? ''} (partial)`.trim() : period(row.from),
          },
        ]
      : []),
    ...(hasGroups ? [{ header: 'Group', value: (row: Row) => row.groups.join(' / ') }] : []),
    { header: 'Value', value: row => number.format(row.value) },
    ...(hasCompare
      ? [
          {
            header: 'Compared',
            value: (row: Row) =>
              row.compare_value === undefined ? '' : number.format(row.compare_value),
          },
        ]
      : []),
  ]);
  const hourlyNote = repeatsPeriods(result.rows)
    ? ['Some rows share a date: Fullstory sends hourly periods without the hour for now.']
    : [];
  return [table, ...totals, ...undefinedNote, ...hourlyNote].join('\n');
}

/** Shows a timestamp as date and minute, and a plain date as it is. */
function period(from: string | undefined): string | undefined {
  return from?.includes('T') ? from.replace('T', ' ').slice(0, 16) : from;
}

/** True when two rows of the same series have the same period, which hides which one is which. */
function repeatsPeriods(rows: Row[]): boolean {
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.from === undefined) continue;
    const key = JSON.stringify([row.segment, row.measure, row.groups, row.from]);
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

export function renderMetric(metric: MetricDetails): string {
  return [
    heading(metric.name, metric.metric_id),
    ...(metric.description ? [metric.description] : []),
    ...(metric.spec ? ['Spec:', indent(JSON.stringify(metric.spec, null, 2))] : []),
    ...renderIssues(metric.issues, 'The spec leaves out', metric.spec !== undefined),
    ...(metric.metric_url ? [link(metric.metric_url)] : []),
  ].join('\n');
}

export function renderSegment(segment: SegmentDetails): string {
  return [
    heading(segment.name, segment.segment_id),
    ...(segment.description ? [segment.description] : []),
    ...(segment.filter ? ['Filter:', indent(JSON.stringify(segment.filter, null, 2))] : []),
    ...renderIssues(segment.issues, 'The filter leaves out', segment.filter !== undefined),
    ...(segment.segment_url ? [link(segment.segment_url)] : []),
  ].join('\n');
}

/** The name and ID on one line, whatever line breaks the name holds. */
function heading(name: string | undefined, id: string): string {
  return printable(`${name ?? '(unnamed)'}  ${id}`);
}

/** What was saved, by name when known, on one line. */
export function savedLine(
  kind: 'metric' | 'segment',
  name: string | undefined,
  id: string,
): string {
  return printable(`Saved ${kind} ${name ?? ''} ${id}`)
    .replace(/\s+/g, ' ')
    .trim();
}

/** The link to Fullstory, on one line. */
export function link(url: string): string {
  return printable(`Open in Fullstory: ${url}`);
}

function renderIssues(issues: Issue[] | undefined, lead: string, shown: boolean): string[] {
  if (!issues?.length) return [];
  // With nothing shown, "leaves out" reads wrong, so the one unsupported issue stands alone.
  const [only] = issues;
  if (!shown && issues.length === 1 && only?.code === 'unsupported' && only.path === undefined) {
    return [printable(issueText(only))];
  }
  // Two issues can say the same thing, so each line shows once.
  return [`${lead}:`, ...new Set(issues.map(issue => `  ${printable(issueText(issue))}`))];
}

function indent(text: string): string {
  return text
    .split('\n')
    .map(line => `  ${line}`)
    .join('\n');
}

export function renderMetricList(list: MetricList): string {
  if (list.metrics.length === 0) return 'No metrics.';
  return [
    formatTable(list.metrics, [
      { header: 'ID', value: metric => metric.metric_id },
      { header: 'Name', value: metric => metric.name },
      { header: 'Updated', value: metric => metric.updated_at?.slice(0, 10) },
      { header: 'By', value: metric => metric.updated_by },
    ]),
    `${list.metrics.length} of ${list.total}`,
  ].join('\n');
}

export function renderSegmentList(list: SegmentList): string {
  if (list.segments.length === 0) return 'No segments.';
  return [
    formatTable(list.segments, [
      { header: 'ID', value: segment => segment.segment_id },
      { header: 'Name', value: segment => segment.name },
      { header: 'Updated', value: segment => segment.updated_at?.slice(0, 10) },
      { header: 'By', value: segment => segment.updated_by },
    ]),
    `${list.segments.length} of ${list.total}`,
  ].join('\n');
}
