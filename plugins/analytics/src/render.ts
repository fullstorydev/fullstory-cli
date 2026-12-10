import { formatTable } from '@fullstory/cli-core';
import type { MetricComputation, MetricList, MetricSummary } from './capabilities/metrics.ts';
import type { SegmentList } from './capabilities/segments.ts';

type Row = MetricComputation['rows'][number];

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });

export function renderComputation(computation: MetricComputation): string {
  const labels = new Map(
    computation.measures.map(measure => [measure.id, measure.label ?? measure.id]),
  );
  const hasSegments = computation.rows.some(row => row.segment !== undefined);
  const hasDates = computation.rows.some(row => row.from !== undefined);
  const hasGroups = computation.rows.some(row => row.groups.length > 0);
  const hasCompare = computation.rows.some(row => row.compare_value !== undefined);
  const multipleMeasures = computation.measures.length > 1;

  const table = formatTable(computation.rows, [
    ...(hasSegments ? [{ header: 'Segment', value: (row: Row) => row.segment }] : []),
    ...(multipleMeasures
      ? [{ header: 'Measure', value: (row: Row) => labels.get(row.measure) }]
      : []),
    ...(hasDates ? [{ header: 'From', value: (row: Row) => row.from }] : []),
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
  const totals = computation.totals.map(
    total => `Total ${labels.get(total.measure) ?? total.measure}: ${number.format(total.value)}`,
  );
  const link = computation.metric?.url ? [`Open in Fullstory: ${computation.metric.url}`] : [];
  return [table, ...totals, ...link].join('\n');
}

export function renderMetric(metric: MetricSummary): string {
  const lines = [
    `${metric.name ?? '(unnamed)'}  ${metric.id}`,
    ...(metric.description ? [metric.description] : []),
    ...metric.measures.map(
      measure =>
        `  ${measure.id}: ${(measure.description ?? measure.name ?? '').replaceAll('\n', ' ').trim()}`,
    ),
    ...(metric.segments.length > 0
      ? [`Segments: ${metric.segments.map(segment => segment.name ?? segment.id).join(', ')}`]
      : []),
    ...(metric.url ? [`Open in Fullstory: ${metric.url}`] : []),
  ];
  return lines.join('\n');
}

export function renderMetricList(list: MetricList): string {
  return [
    formatTable(list.metrics, [
      { header: 'ID', value: metric => metric.id },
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
      { header: 'ID', value: segment => segment.id },
      { header: 'Name', value: segment => segment.name },
      { header: 'Updated', value: segment => segment.updated_at?.slice(0, 10) },
      { header: 'By', value: segment => segment.updated_by },
    ]),
    `${list.segments.length} of ${list.total}`,
  ].join('\n');
}
