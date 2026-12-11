import { formatTable } from '@fullstory/cli-core';
import type { MetricComputation, MetricDetails, MetricList } from './capabilities/metrics.ts';
import type { SegmentDetails, SegmentList } from './capabilities/segments.ts';
import type { Issue } from './capabilities/shared.ts';

type Row = MetricComputation['result']['rows'][number];

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });

export function renderComputation(computation: MetricComputation): string {
  const { result } = computation;
  const labels = new Map(result.measures.map(measure => [measure.id, measure.label ?? measure.id]));
  const hasSegments = result.rows.some(row => row.segment !== undefined);
  const hasDates = result.rows.some(row => row.from !== undefined);
  const hasGroups = result.rows.some(row => row.groups.length > 0);
  const hasCompare = result.rows.some(row => row.compare_value !== undefined);
  const multipleMeasures = result.measures.length > 1;

  const table = formatTable(result.rows, [
    ...(hasSegments ? [{ header: 'Segment', value: (row: Row) => row.segment }] : []),
    ...(multipleMeasures
      ? [{ header: 'Measure', value: (row: Row) => labels.get(row.measure) }]
      : []),
    ...(hasDates ? [{ header: 'From', value: (row: Row) => period(row.from) }] : []),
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
  const totals = result.totals.map(
    total => `Total ${labels.get(total.measure) ?? total.measure}: ${number.format(total.value)}`,
  );
  const notes = repeatsPeriods(result.rows)
    ? ['Some rows share a date: Fullstory sends hourly periods without the hour for now.']
    : [];
  return [table, ...totals, ...notes].join('\n');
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
    title(metric.name, metric.metric_id),
    ...(metric.description ? [metric.description] : []),
    ...(metric.spec ? ['Spec:', indent(JSON.stringify(metric.spec, null, 2))] : []),
    ...renderIssues(metric.issues, 'The spec leaves out'),
    ...(metric.metric_url ? [`Open in Fullstory: ${metric.metric_url}`] : []),
  ].join('\n');
}

export function renderSegment(segment: SegmentDetails): string {
  return [
    title(segment.name, segment.segment_id),
    ...(segment.description ? [segment.description] : []),
    ...(segment.filter
      ? ['Filter:', indent(JSON.stringify(segment.filter, null, 2))]
      : ["The filter format can't show this segment yet."]),
    ...renderIssues(segment.issues, 'The filter leaves out'),
    ...(segment.segment_url ? [`Open in Fullstory: ${segment.segment_url}`] : []),
  ].join('\n');
}

/** The ID alone when the backend sends no name. */
function title(name: string | undefined, id: string): string {
  return name ? `${name}  ${id}` : id;
}

function renderIssues(issues: Issue[] | undefined, lead: string): string[] {
  if (!issues?.length) return [];
  const lines = issues.map(issue => {
    const message = issue.message ?? issue.code ?? '';
    const showPath = issue.path && !message.startsWith(issue.path);
    return `  ${showPath ? `${issue.path}: ` : ''}${message}`;
  });
  return [`${lead}:`, ...new Set(lines)];
}

function indent(text: string): string {
  return text
    .split('\n')
    .map(line => `  ${line}`)
    .join('\n');
}

export function renderMetricList(list: MetricList): string {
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
