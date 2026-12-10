import {
  asArray,
  asNumber,
  asObject,
  asString,
  compact,
  defineCapability,
  ExitCode,
  FullstoryError,
  type McpTransport,
} from '@fullstory/cli-core';
import { type Issue, invalidSpec, type TimeRange } from './shared.ts';

// The output types below are the `--json` contract. Field names follow the v3 REST API, so
// moving a capability from MCP to REST doesn't change them.

export interface Measure {
  id: string;
  label?: string;
}

export interface MetricRow {
  measure: string;
  /** Start of the bucket for a trend. */
  from?: string;
  /** End of the bucket for a trend, when known. */
  to?: string;
  /** One value per breakdown dimension, in order. Empty for a single number or a trend. */
  groups: string[];
  value: number;
  compare_value?: number;
  /** The segment this row is for, when a saved metric compares segments. */
  segment?: string;
  /** True when the bucket isn't over yet. */
  partial?: boolean;
}

export interface MetricTotal {
  measure: string;
  value: number;
  compare_value?: number;
}

export interface MetricComputation {
  /** The saved metric, when one was computed. */
  metric?: { id: string; url?: string };
  measures: Measure[];
  rows: MetricRow[];
  totals: MetricTotal[];
  /** Values that were undefined, such as a ratio over an empty group. They are 0 in rows. */
  undefined_values: string[];
}

// MCP preset names differ from REST. The CLI takes the REST names.
const mcpTimeRanges: Record<TimeRange['preset'] & string, string> = {
  past_24_hours: 'last_24_hours',
  yesterday: 'last_day',
  past_7_days: 'last_7_days',
  past_30_days: 'last_30_days',
  past_90_days: 'last_90_days',
  past_year: 'last_year',
  this_month: 'this_month',
};

export const savedMetricTimeRanges = Object.keys(mcpTimeRanges);

export interface ComputeSavedMetric {
  id: string;
  timeRange?: TimeRange;
}

/** Computes a saved metric. There's no REST route for this yet. */
export const computeSavedMetric = defineCapability<ComputeSavedMetric, MetricComputation>({
  id: 'analytics.metrics.compute',
  serves: 'mcp',
  readOnly: true,
  mcp: async ({ id, timeRange }, mcp) => {
    const { structured } = await mcp.callTool('compute_metric', {
      metric_id: id,
      ...(timeRange?.preset && { time_range: mcpTimeRanges[timeRange.preset] }),
      ...(timeRange?.from && { start_date: timeRange.from, end_date: timeRange.to }),
    });
    return fromComputeMetricTool(structured);
  },
});

/**
 * Maps `compute_metric` output. A metric has one shape (single, table or trend) per measure,
 * at the top level for one measure, under `measures` for several, and under `segments` when it
 * compares segments.
 */
export function fromComputeMetricTool(structured: unknown): MetricComputation {
  const output = asObject(structured);
  const id = asString(output.metric_id);
  const url = asString(output.metric_url);
  const computation: MetricComputation = {
    ...(id && { metric: { id, ...(url && { url }) } }),
    measures: [],
    rows: [],
    totals: [],
    undefined_values: [],
  };

  const addMeasure = (
    measure: Record<string, unknown>,
    fallbackId: string,
    segment: string | undefined,
  ) => {
    const measureId = asString(measure.id) ?? fallbackId;
    if (!computation.measures.some(known => known.id === measureId)) {
      const label = asString(measure.name);
      computation.measures.push({ id: measureId, ...(label && { label }) });
    }
    addShapes(computation, measure, measureId, segment);
  };
  // Several measures sit under `measures`. One measure sits on the object itself.
  const addMeasures = (source: Record<string, unknown>, segment: string | undefined) => {
    const measures = asArray(source.measures).map(asObject);
    if (measures.length === 0) {
      addMeasure(source, 'A', segment);
      return;
    }
    for (const [index, measure] of measures.entries()) {
      addMeasure(measure, measureId(index), segment);
    }
  };

  const segments = asArray(output.segments);
  if (segments.length > 0) {
    for (const entry of segments.map(asObject)) {
      const segment =
        asString(asObject(entry.segment).name) ??
        asString(entry.segment) ??
        String(entry.index ?? '');
      addMeasures(entry, segment);
    }
    return computation;
  }
  addMeasures(output, undefined);
  return computation;
}

function measureId(index: number): string {
  return String.fromCharCode(65 + index);
}

function addShapes(
  computation: MetricComputation,
  source: Record<string, unknown>,
  measure: string,
  segment: string | undefined,
): void {
  const withSegment = segment === undefined ? {} : { segment };
  const single = source.single === undefined ? undefined : asObject(source.single);
  if (single) {
    computation.rows.push({
      measure,
      groups: [],
      value: asNumber(single.value) ?? 0,
      ...compareValue(single.comparison),
      ...withSegment,
    });
  }

  const table = source.table === undefined ? undefined : asObject(source.table);
  if (table) {
    for (const row of asArray(table.rows).map(asObject)) {
      computation.rows.push({
        measure,
        groups: asArray(row.group ?? row.groups).map(group => String(group)),
        value: asNumber(row.value) ?? 0,
        ...compareValue(row.comparison),
        ...withSegment,
      });
    }
    const total = asNumber(table.total);
    if (total !== undefined) computation.totals.push({ measure, value: total });
  }

  const trend = source.trend === undefined ? undefined : asObject(source.trend);
  if (trend) {
    for (const row of asArray(trend.rows).map(asObject)) {
      const from = asString(row.date);
      computation.rows.push({
        measure,
        ...(from && { from }),
        groups: [],
        value: asNumber(row.value) ?? 0,
        ...compareValue(row.comparison),
        ...withSegment,
      });
    }
  }
}

function compareValue(comparison: unknown): { compare_value?: number } {
  const value = typeof comparison === 'number' ? comparison : asNumber(asObject(comparison).value);
  return value === undefined ? {} : { compare_value: value };
}

/**
 * A metric spec, as the v3 compute endpoint takes it: measures, time_range, view, and optional
 * segments, segment_scope, compare and show.
 */
export type MetricSpec = Record<string, unknown>;

const definitionFields = ['measures'];
const queryFields = ['time_range', 'view', 'segments', 'segment_scope', 'compare', 'show'];

/** Computes a metric spec. The same spec works on both backends. */
export const computeMetricSpec = defineCapability<MetricSpec, MetricComputation>({
  id: 'analytics.metrics.compute-spec',
  serves: 'mcp',
  readOnly: true,
  mcp: async (spec, mcp) => {
    const { structured } = await mcp.callTool('v2_compute_metric', toV2Arguments(spec));
    const output = asObject(structured);
    if (output.valid === false) throw invalidSpec(asArray(output.issues) as Issue[]);
    return fromV3Result(output);
  },
  rest: async (spec, rest) =>
    fromV3Result(asObject(await rest.request('POST', '/v3beta/analytics/metrics/compute', spec))),
});

/** The v2 MCP tools split a spec into what to count and how to see it. */
export function toV2Arguments(spec: MetricSpec): Record<string, unknown> {
  const pick = (fields: string[]) =>
    Object.fromEntries(Object.entries(spec).filter(([key]) => fields.includes(key)));
  const unknown = Object.keys(spec).filter(
    key => !definitionFields.includes(key) && !queryFields.includes(key),
  );
  if (unknown.length > 0) {
    throw new FullstoryError(`The spec has fields the CLI doesn't know: ${unknown.join(', ')}.`, {
      exitCode: ExitCode.InvalidSpec,
      hint: `Use only ${[...definitionFields, ...queryFields].join(', ')}.`,
    });
  }
  return {
    definition: { version: 'v0', kind: 'metric', ...pick(definitionFields) },
    query: pick(queryFields),
  };
}

/** Maps the v3 result, which both the REST endpoint and `v2_compute_metric` return. */
export function fromV3Result(output: Record<string, unknown>): MetricComputation {
  const result = asObject(output.result);
  return {
    measures: asArray(result.measures).map(entry => {
      const measure = asObject(entry);
      const label = asString(measure.label);
      return { id: asString(measure.id) ?? '', ...(label && { label }) };
    }),
    rows: asArray(result.rows).map(entry => {
      const row = asObject(entry);
      const from = asString(row.from);
      const to = asString(row.to);
      const compare = asNumber(row.compare_value);
      return {
        measure: asString(row.measure) ?? '',
        ...(from && { from }),
        ...(to && { to }),
        groups: asArray(row.groups).map(group => String(group)),
        value: asNumber(row.value) ?? 0,
        ...(compare !== undefined && { compare_value: compare }),
        ...(row.partial === true && { partial: true }),
      };
    }),
    totals: asArray(result.totals).map(entry => {
      const total = asObject(entry);
      const compare = asNumber(total.compare_value);
      return {
        measure: asString(total.measure) ?? '',
        value: asNumber(total.value) ?? 0,
        ...(compare !== undefined && { compare_value: compare }),
      };
    }),
    undefined_values: asArray(output.undefined_values).map(value => String(value)),
  };
}

// Saved metrics

export interface MetricSummary {
  id: string;
  url?: string;
  name?: string;
  description?: string;
  created_by?: string;
  created_at?: string;
  updated_by?: string;
  updated_at?: string;
  starred?: boolean;
  measures: Array<{ id: string; name?: string; type?: string; description?: string }>;
  segments: Array<{ id: string; name?: string; description?: string }>;
}

export interface MetricList {
  metrics: MetricSummary[];
  /** How many metrics matched before limit and offset. */
  total: number;
}

export interface ListMetrics {
  id?: string | undefined;
  search?: string | undefined;
  mine?: boolean | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

/** Finds saved metrics by ID, by name, or the ones you created. */
export const listMetrics = defineCapability<ListMetrics, MetricList>({
  id: 'analytics.metrics.list',
  serves: 'mcp',
  readOnly: true,
  mcp: async (query, mcp) => fromGetMetricTool(await callGet(mcp, 'get_metric', query)),
});

async function callGet(mcp: McpTransport, tool: string, query: ListMetrics): Promise<unknown> {
  const { structured } = await mcp.callTool(tool, {
    ...(query.id && { id: query.id }),
    ...(query.search && { regex: query.search }),
    ...(query.mine && { owned: true }),
    ...(query.limit !== undefined && { limit: query.limit }),
    ...(query.offset !== undefined && { offset: query.offset }),
  });
  return structured;
}

export function fromGetMetricTool(structured: unknown): MetricList {
  const output = asObject(structured);
  const metrics = asArray(output.metrics).map(entry => {
    const metric = asObject(entry);
    return compact({
      id: asString(metric.metric_id) ?? '',
      url: asString(metric.metric_url),
      name: asString(metric.name),
      description: asString(metric.description),
      created_by: asString(metric.created_by),
      created_at: asString(metric.created_at),
      updated_by: asString(metric.last_updated_by),
      updated_at: asString(metric.last_updated_at),
      starred: typeof metric.starred === 'boolean' ? metric.starred : undefined,
      measures: asArray(metric.measures).map(item => {
        const measure = asObject(item);
        return compact({
          id: asString(measure.id) ?? '',
          name: asString(measure.name),
          type: asString(measure.type),
          description: asString(measure.description)?.trim(),
        });
      }),
      segments: asArray(metric.segments).map(item => {
        const segment = asObject(item);
        return compact({
          id: asString(segment.segment_id) ?? '',
          name: asString(segment.name),
          description: asString(segment.segment_description),
        });
      }),
    }) as MetricSummary;
  });
  return { metrics, total: asNumber(output.total_matched) ?? metrics.length };
}

export interface CreateMetric {
  question: string;
  type: 'single_number' | 'top_n' | 'trend';
  name?: string;
  description?: string;
  timeRange?: TimeRange;
  segments?: string[];
}

export interface CreatedMetric {
  id: string;
  url?: string;
  name?: string;
  description?: string;
  type?: string;
  warnings: string[];
}

// The builder runs a model and can take a while.
const builderTimeoutMs = 180_000;

/** Builds and saves a metric from a plain language question. */
export const createMetric = defineCapability<CreateMetric, CreatedMetric>({
  id: 'analytics.metrics.create',
  serves: 'mcp',
  readOnly: false,
  mcp: async (input, mcp) => {
    const { structured } = await mcp.callTool(
      'build_metric',
      {
        query: input.question,
        output_type: input.type,
        ...(input.name && { metric_name: input.name }),
        ...(input.description && { metric_description: input.description }),
        ...(input.timeRange?.preset && { time_range: mcpTimeRanges[input.timeRange.preset] }),
        ...(input.timeRange?.from && {
          start_date: input.timeRange.from,
          end_date: input.timeRange.to,
        }),
        ...(input.segments?.length && { segment_ids: input.segments }),
      },
      { timeoutMs: builderTimeoutMs },
    );
    const output = asObject(structured);
    return compact({
      id: asString(output.metric_id) ?? '',
      url: asString(output.metric_url),
      name: asString(output.metric_name),
      description: asString(output.metric_description),
      type: asString(output.output_type),
      warnings: asArray(output.warnings).map(warning => String(warning)),
    }) as CreatedMetric;
  },
});
