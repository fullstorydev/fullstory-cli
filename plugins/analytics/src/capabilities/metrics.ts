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
  readJsonObject,
  withToolFallback,
} from '@fullstory/cli-core';
import {
  findSaved,
  type Issue,
  invalidSpec,
  quotedList,
  restSpecError,
  type TimeRange,
  toolIssues,
  unsupported,
  withSearch,
} from './shared.ts';

// The output types below are the `--json` contract. Each one is the output of the v3 REST API,
// or of the v2 MCP tool where v3 has no route yet. A capability that still runs on a v1 tool maps
// its output into that shape, so moving to v2 or REST doesn't change it. Fields a v1 tool can't
// fill are left out.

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
  /**
   * The segment this row is for, when a saved metric compares segments. The one v1 field kept
   * with no v3 equivalent: v1 saved metrics can compare segments, and v3 has no field for it yet.
   */
  segment?: string;
  /** True when the bucket isn't over yet. Left out when the backend doesn't say. */
  partial?: boolean;
}

export interface MetricTotal {
  measure: string;
  value: number;
  compare_value?: number;
  /** The segment this total is for, when a saved metric compares segments, as on rows. */
  segment?: string;
}

export interface MetricResult {
  measures: Measure[];
  rows: MetricRow[];
  totals: MetricTotal[];
}

/** The v3 compute response. */
export interface MetricComputation {
  result: MetricResult;
  /** Values that were undefined, such as a ratio over an empty group. They are 0 in rows. */
  undefined_values: string[];
}

// MCP preset names differ from REST. The CLI takes the REST names.
const mcpTimeRanges: Record<TimeRange['preset'] & string, string> = {
  today: 'today',
  past_24_hours: 'last_24_hours',
  yesterday: 'yesterday',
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

/**
 * Computes a saved metric. It maps `compute_metric` for now. REST has a route for this
 * (`POST /v3beta/analytics/metrics/{id}/compute`), and moving to it, which also brings the hours
 * in trend rows, is a later change.
 */
export const computeSavedMetric = defineCapability<ComputeSavedMetric, MetricComputation>({
  id: 'analytics.metrics.compute',
  serves: 'mcp',
  readOnly: true,
  mcp: async ({ id, timeRange }, mcp) => {
    const { structured } = await findSaved('metric', id, () =>
      mcp.callTool('compute_metric', {
        metric_id: id,
        ...(timeRange?.preset && { time_range: mcpTimeRanges[timeRange.preset] }),
        ...(timeRange?.from && { start_date: timeRange.from, end_date: timeRange.to }),
      }),
    );
    return fromComputeMetricTool(structured);
  },
});

/**
 * Maps `compute_metric` output. A metric has one shape (single, table or trend) per measure,
 * at the top level for one measure, under `measures` for several, and under `segments` when it
 * compares segments. Compare to past puts the prior period in each shape's `comparison`.
 */
export function fromComputeMetricTool(structured: unknown): MetricComputation {
  const output = asObject(structured);
  const result: MetricResult = { measures: [], rows: [], totals: [] };
  const computation: MetricComputation = { result, undefined_values: [] };

  const addMeasure = (
    measure: Record<string, unknown>,
    fallbackId: string,
    segment: string | undefined,
  ) => {
    const measureId = asString(measure.id) ?? fallbackId;
    if (!result.measures.some(known => known.id === measureId)) {
      const label = asString(measure.name);
      result.measures.push({ id: measureId, ...(label && { label }) });
    }
    addShapes(result, measure, measureId, segment);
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
  result: MetricResult,
  source: Record<string, unknown>,
  measure: string,
  segment: string | undefined,
): void {
  const withSegment = segment === undefined ? {} : { segment };
  const single = source.single === undefined ? undefined : asObject(source.single);
  if (single) {
    result.rows.push({
      measure,
      groups: [],
      value: asNumber(single.value) ?? 0,
      ...compareValue(asObject(single.comparison).value),
      ...withSegment,
    });
  }

  const table = source.table === undefined ? undefined : asObject(source.table);
  if (table) {
    // The prior period ranks its groups on its own, so match them by name.
    const pastByGroup = new Map<string, unknown>();
    for (const row of asArray(asObject(table.comparison).rows).map(asObject)) {
      const group = groupOf(row);
      if (group !== undefined) pastByGroup.set(group, row.value);
    }
    for (const row of asArray(table.rows).map(asObject)) {
      const group = groupOf(row);
      result.rows.push({
        measure,
        groups: group === undefined ? [] : [group],
        value: asNumber(row.value) ?? 0,
        ...compareValue(group === undefined ? undefined : pastByGroup.get(group)),
        ...withSegment,
      });
    }
    const total = asNumber(table.total);
    if (total !== undefined) {
      result.totals.push({
        measure,
        value: total,
        ...compareValue(asObject(table.comparison).total),
        ...withSegment,
      });
    }
  }

  const trend = source.trend === undefined ? undefined : asObject(source.trend);
  if (trend) {
    // The prior period has its own dates, so match its buckets by position.
    const past = asArray(asObject(trend.comparison).rows).map(asObject);
    for (const [index, row] of asArray(trend.rows).map(asObject).entries()) {
      const from = asString(row.date);
      result.rows.push({
        measure,
        ...(from && { from }),
        groups: [],
        value: asNumber(row.value) ?? 0,
        ...compareValue(past[index]?.value),
        ...withSegment,
      });
    }
  }
}

// Any string is a group, the empty string too: it is a dimension with no value.
function groupOf(row: Record<string, unknown>): string | undefined {
  return typeof row.group === 'string' ? row.group : undefined;
}

function compareValue(value: unknown): { compare_value?: number } {
  const number = asNumber(value);
  return number === undefined ? {} : { compare_value: number };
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
  mcp: (spec, mcp) =>
    withToolFallback(
      async () => {
        const { structured } = await mcp.callTool('v2_compute_metric', toV2Arguments(spec));
        const output = asObject(structured);
        if (output.valid === false) throw invalidSpec('metric', output.issues);
        return fromV3Result(output);
      },
      () => {
        throw new FullstoryError("This org can't compute a metric from a spec yet.", {
          exitCode: ExitCode.Auth,
          hint: 'Compute a saved metric instead, with fullstory analytics metrics compute <id>.',
        });
      },
    ),
  rest: async (spec, rest) => {
    // REST ignores fields it doesn't know, so check here as MCP does.
    checkSpecFields(spec);
    try {
      return fromV3Result(
        asObject(await rest.request('POST', '/v3beta/analytics/metrics/compute', spec)),
      );
    } catch (error) {
      throw restSpecError(error);
    }
  },
});

/** A spec from a file, or stdin for -, with only the fields the spec format has. */
export async function readSpec(path: string): Promise<MetricSpec> {
  const spec = (await readJsonObject(path)) as MetricSpec;
  checkSpecFields(spec);
  return spec;
}

/** Rejects fields the spec format doesn't have, so a typo never computes something else. */
export function checkSpecFields(spec: MetricSpec): void {
  const unknown = Object.keys(spec).filter(
    key => !definitionFields.includes(key) && !queryFields.includes(key),
  );
  if (unknown.length > 0) {
    throw new FullstoryError(`The spec has fields the CLI doesn't know: ${quotedList(unknown)}.`, {
      exitCode: ExitCode.InvalidSpec,
      hint: `Use only ${[...definitionFields, ...queryFields].join(', ')}.`,
    });
  }
}

/** The v2 MCP tools split a spec into what to count and how to see it. */
export function toV2Arguments(spec: MetricSpec): Record<string, unknown> {
  checkSpecFields(spec);
  const pick = (fields: string[]) =>
    Object.fromEntries(Object.entries(spec).filter(([key]) => fields.includes(key)));
  return {
    definition: { version: 'v0', kind: 'metric', ...pick(definitionFields) },
    query: pick(queryFields),
  };
}

/** Maps the v3 result, which both the REST endpoint and `v2_compute_metric` return. */
export function fromV3Result(output: Record<string, unknown>): MetricComputation {
  return {
    result: fromV3Rows(asObject(output.result)),
    undefined_values: asArray(output.undefined_values).map(value => String(value)),
  };
}

function fromV3Rows(result: Record<string, unknown>): MetricResult {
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
        ...(typeof row.partial === 'boolean' && { partial: row.partial }),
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
  };
}

/** The v2 tools split a saved spec in two. The CLI shows it as one spec, as v3 takes it. */
export function fromV2Spec(definition: unknown, query: unknown): MetricSpec {
  const { version: _version, kind: _kind, ...what } = asObject(definition);
  return { ...what, ...asObject(query) };
}

// Saved metrics

export interface MetricSummary {
  metric_id: string;
  metric_url?: string;
  name?: string;
  /** Text a person saved with the metric. */
  description?: string;
  /** What the metric counts, written by Fullstory from its definition. */
  summary?: string;
  created_by?: string;
  created_at?: string;
  updated_by?: string;
  updated_at?: string;
  starred?: boolean;
  /** summary: what the measure counts, or its formula, written by Fullstory. */
  measures: Array<{ id: string; name?: string; type?: string; summary?: string }>;
  /** summary: who the segment matches, written by Fullstory. */
  segments: Array<{ segment_id: string; name?: string; summary?: string }>;
}

export interface MetricList {
  metrics: MetricSummary[];
  /** How many metrics matched before limit and offset. */
  total: number;
}

export interface ListMetrics {
  search?: string | undefined;
  mine?: boolean | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

/** Finds saved metrics by name, or the ones you created. No v2 tool lists metrics yet. */
export const listMetrics = defineCapability<ListMetrics, MetricList>({
  id: 'analytics.metrics.list',
  serves: 'mcp',
  readOnly: true,
  mcp: async (query, mcp) =>
    fromGetMetricTool(await withSearch(query.search, () => callGetMetric(mcp, query))),
});

async function callGetMetric(
  mcp: McpTransport,
  query: ListMetrics & { id?: string },
): Promise<unknown> {
  const { structured } = await mcp.callTool('get_metric', {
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
      metric_id: asString(metric.metric_id) ?? '',
      metric_url: asString(metric.metric_url),
      name: asString(metric.name),
      description: asString(metric.description),
      summary: asString(metric.metric_description)?.trim(),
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
          summary: asString(measure.description)?.trim(),
        });
      }),
      segments: asArray(metric.segments).map(item => {
        const segment = asObject(item);
        return compact({
          segment_id: asString(segment.segment_id) ?? '',
          name: asString(segment.name),
          summary: asString(segment.segment_description)?.trim(),
        });
      }),
    }) as MetricSummary;
  });
  return { metrics, total: asNumber(output.total_matched) ?? metrics.length };
}

export interface MetricDetails {
  metric_id: string;
  metric_url?: string;
  name?: string;
  /** Text a person saved with the metric. */
  description?: string;
  /** What the metric counts, written by Fullstory. Only the v1 fallback sends it. */
  summary?: string;
  /** The metric as a spec that compute --file and create --file take. */
  spec?: MetricSpec;
  /** False when the spec can't show all of the metric. issues says what is missing. */
  valid?: boolean;
  issues?: Issue[];
}

/**
 * One saved metric, with its spec. Falls back to `get_metric`, which has no spec, for an org
 * that can't use the v2 tools.
 */
export const getMetric = defineCapability<{ id: string }, MetricDetails>({
  id: 'analytics.metrics.get',
  serves: 'mcp',
  readOnly: true,
  mcp: ({ id }, mcp) =>
    findSaved('metric', id, () =>
      withToolFallback(
        async () => fromV2GetMetric((await mcp.callTool('v2_get_metric', { id })).structured),
        async () => {
          const [metric] = fromGetMetricTool(await callGetMetric(mcp, { id })).metrics;
          return metric && summaryDetails(metric);
        },
      ),
    ),
});

export function fromV2GetMetric(structured: unknown): MetricDetails {
  const output = asObject(structured);
  const issues = toolIssues('metric', output.issues);
  return compact({
    metric_id: asString(output.metric_id) ?? '',
    metric_url: asString(output.metric_url),
    name: asString(output.name),
    description: asString(output.description),
    spec:
      output.definition || output.query ? fromV2Spec(output.definition, output.query) : undefined,
    valid: output.valid === true,
    issues: issues.length > 0 ? issues : undefined,
  }) as MetricDetails;
}

function summaryDetails(metric: MetricSummary): MetricDetails {
  return compact({
    metric_id: metric.metric_id,
    metric_url: metric.metric_url,
    name: metric.name,
    description: metric.description,
    summary: metric.summary,
    ...unsupported('spec'),
  }) as MetricDetails;
}

export interface CreatedMetric {
  metric_id: string;
  metric_url?: string;
}

export interface CreateMetric {
  spec: MetricSpec;
  name?: string;
  description?: string;
}

/** Saves a metric spec. Nothing runs a model, so it's quick. */
export const createMetric = defineCapability<CreateMetric, CreatedMetric>({
  id: 'analytics.metrics.create',
  serves: 'mcp',
  readOnly: false,
  mcp: (input, mcp) =>
    withToolFallback(
      async () => {
        const { structured } = await mcp.callTool('v2_build_metric', {
          ...toV2Arguments(input.spec),
          ...(input.name && { name: input.name }),
          ...(input.description && { description: input.description }),
        });
        const output = asObject(structured);
        if (output.valid === false) throw invalidSpec('metric', output.issues);
        return compact({
          metric_id: asString(output.metric_id) ?? '',
          metric_url: asString(output.metric_url),
        }) as CreatedMetric;
      },
      () => {
        throw new FullstoryError("This org can't save a metric from a spec yet.", {
          exitCode: ExitCode.Auth,
          hint: 'Describe the metric in words instead, with fullstory analytics metrics create "<question>" --type <type>.',
        });
      },
    ),
});

export interface BuildMetric {
  question: string;
  type: 'single_number' | 'top_n' | 'trend';
  name?: string;
  description?: string;
  timeRange?: TimeRange;
  segments?: string[];
}

export interface BuiltMetric extends CreatedMetric {
  name?: string;
  description?: string;
  warnings: string[];
}

// The builder runs a model and can take a while.
const builderTimeoutMs = 180_000;

/** Builds and saves a metric from a plain language question. Only MCP runs the model. */
export const buildMetric = defineCapability<BuildMetric, BuiltMetric>({
  id: 'analytics.metrics.build',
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
      metric_id: asString(output.metric_id) ?? '',
      metric_url: asString(output.metric_url),
      name: asString(output.metric_name),
      description: asString(output.metric_description),
      warnings: asArray(output.warnings).map(warning => String(warning)),
    }) as BuiltMetric;
  },
});
