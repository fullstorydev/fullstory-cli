import {
  type Capability,
  ExitCode,
  FullstoryError,
  type McpTransport,
  type RestTransport,
  ToolUnavailableError,
} from '@fullstory/cli-core';
import { describe, expect, it } from 'vitest';
import {
  buildMetric,
  computeMetricSpec,
  computeSavedMetric,
  createMetric,
  fromComputeMetricTool,
  fromGetMetricTool,
  fromV2Spec,
  getMetric,
  listMetrics,
  type MetricComputation,
  toV2Arguments,
} from '../src/capabilities/metrics.ts';
import {
  buildSegment,
  createSegment,
  fromGetSegmentTool,
  getSegment,
  listSegments,
} from '../src/capabilities/segments.ts';
import { timeRangePresets } from '../src/capabilities/shared.ts';

function mcpReturning(structured: unknown, calls: unknown[] = []): McpTransport {
  return {
    callTool: async (name, args) => {
      calls.push({ name, args });
      return { structured, text: JSON.stringify(structured) };
    },
  };
}

/** Answers per tool. A tool missing from the map is one the org can't use. */
function mcpWithTools(tools: Record<string, unknown>, calls: unknown[] = []): McpTransport {
  return {
    callTool: async (name, args) => {
      calls.push({ name, args });
      if (!(name in tools)) throw new ToolUnavailableError(name);
      return { structured: tools[name], text: JSON.stringify(tools[name]) };
    },
  };
}

function restReturning(body: unknown, calls: unknown[] = []): RestTransport {
  return {
    request: async (method, path, requestBody) => {
      calls.push({ method, path, body: requestBody });
      return body as never;
    },
  };
}

/** Answers every call with nothing, and keeps the options each call passed. */
function mcpRecordingOptions(options: unknown[]): McpTransport {
  return {
    callTool: async (_name, _args, callOptions) => {
      options.push(callOptions);
      return { structured: {}, text: '{}' };
    },
  };
}

/** Fails every call the way the MCP client reports a tool error. */
function mcpFailing(text: string, exitCode = ExitCode.InvalidSpec): McpTransport {
  return {
    callTool: async () => {
      throw new FullstoryError(text, { exitCode });
    },
  };
}

const rejectedWithoutIssues = {
  exitCode: ExitCode.InvalidSpec,
  message: 'Fullstory rejected the spec without saying why.',
  hint: 'Check the spec and run it again.',
};

async function onBoth<I, O>(
  capability: Capability<I, O>,
  input: I,
  mcp: McpTransport,
  rest: RestTransport,
) {
  const viaMcp = await capability.mcp?.(input, mcp);
  const viaRest = await capability.rest?.(input, rest);
  return { viaMcp, viaRest };
}

describe('computeSavedMetric', () => {
  it('maps a trend from compute_metric, as the tool returns it', () => {
    const toolOutput = {
      measures: [
        {
          id: 'A',
          trend: {
            rows: [
              { date: '2026-12-04', value: 0 },
              { date: '2026-12-05', value: 144 },
            ],
          },
        },
      ],
      metric_id: 'metric-1',
      metric_url: 'https://app.fullstory.com/ui/o-1-na1/metrics/details/metric-1',
    };
    expect(fromComputeMetricTool(toolOutput)).toEqual<MetricComputation>({
      result: {
        measures: [{ id: 'A' }],
        rows: [
          { measure: 'A', from: '2026-12-04', groups: [], value: 0 },
          { measure: 'A', from: '2026-12-05', groups: [], value: 144 },
        ],
        totals: [],
      },
      undefined_values: [],
    });
  });

  it('maps a single number and a table with its total', () => {
    expect(
      fromComputeMetricTool({ single: { value: 42, comparison: { value: 40 } } }).result.rows,
    ).toEqual([{ measure: 'A', groups: [], value: 42, compare_value: 40 }]);
    const table = fromComputeMetricTool({
      table: {
        total: 10,
        rows: [
          { group: '/home', value: 7 },
          { group: '/cart', value: 3 },
          { group: '', value: 0 },
          { value: 0 },
        ],
      },
    });
    expect(table.result.rows.map(row => row.groups)).toEqual([['/home'], ['/cart'], [''], []]);
    expect(table.result.totals).toEqual([{ measure: 'A', value: 10 }]);
  });

  it('matches table compare values by group', () => {
    const table = fromComputeMetricTool({
      table: {
        total: 10,
        rows: [
          { group: '/home', value: 7 },
          { group: '/cart', value: 3 },
          { group: '/new', value: 1 },
        ],
        comparison: {
          total: 9,
          rows: [
            { group: '/cart', value: 4 },
            { group: '/home', value: 5 },
            { group: '/gone', value: 2 },
          ],
        },
      },
    });
    expect(table.result.rows).toEqual([
      { measure: 'A', groups: ['/home'], value: 7, compare_value: 5 },
      { measure: 'A', groups: ['/cart'], value: 3, compare_value: 4 },
      { measure: 'A', groups: ['/new'], value: 1 },
    ]);
    expect(table.result.totals).toEqual([{ measure: 'A', value: 10, compare_value: 9 }]);
  });

  it('keeps an empty group as a group, and matches its prior row', () => {
    const table = fromComputeMetricTool({
      table: {
        total: 7,
        rows: [
          { group: '', value: 5 },
          { group: '/b', value: 2 },
        ],
        comparison: { total: 4, rows: [{ group: '', value: 4 }, { value: 9 }] },
      },
    });
    expect(table.result.rows).toEqual([
      { measure: 'A', groups: [''], value: 5, compare_value: 4 },
      { measure: 'A', groups: ['/b'], value: 2 },
    ]);
  });

  it('matches trend compare values by position, since the prior period has other dates', () => {
    const trend = fromComputeMetricTool({
      trend: {
        rows: [
          { date: '2026-12-08', value: 3 },
          { date: '2026-12-09', value: 4 },
          { date: '2026-12-10', value: 5 },
        ],
        comparison: {
          rows: [
            { date: '2026-12-01', value: 1 },
            { date: '2026-12-02', value: 2 },
          ],
        },
      },
    });
    expect(trend.result.rows).toEqual([
      { measure: 'A', from: '2026-12-08', groups: [], value: 3, compare_value: 1 },
      { measure: 'A', from: '2026-12-09', groups: [], value: 4, compare_value: 2 },
      { measure: 'A', from: '2026-12-10', groups: [], value: 5 },
    ]);
  });

  it('matches compare values per measure', () => {
    const computation = fromComputeMetricTool({
      measures: [
        {
          id: 'A',
          table: {
            rows: [{ group: 'x', value: 1 }],
            comparison: { rows: [{ group: 'x', value: 9 }] },
          },
        },
        { id: 'B', single: { value: 2, comparison: { value: 8 } } },
      ],
    });
    expect(computation.result.rows).toEqual([
      { measure: 'A', groups: ['x'], value: 1, compare_value: 9 },
      { measure: 'B', groups: [], value: 2, compare_value: 8 },
    ]);
  });

  it('takes each measure name as its label', () => {
    const computation = fromComputeMetricTool({
      measures: [
        { id: 'A', name: 'Views', single: { value: 1 } },
        { id: 'B', single: { value: 2 } },
      ],
    });
    expect(computation.result.measures).toEqual([{ id: 'A', label: 'Views' }, { id: 'B' }]);
  });

  it('labels rows with their segment when the metric compares segments', () => {
    const computation = fromComputeMetricTool({
      segments: [
        { segment: 'Mobile', index: 0, single: { value: 1 } },
        { segment: 'Desktop', index: 1, single: { value: 2 } },
      ],
    });
    expect(computation.result.rows.map(row => [row.segment, row.value])).toEqual([
      ['Mobile', 1],
      ['Desktop', 2],
    ]);
  });

  it('ties each table total to its segment when the metric compares segments', () => {
    const computation = fromComputeMetricTool({
      segments: [
        { segment: 'Mobile', index: 0, table: { total: 120, rows: [{ group: '/a', value: 120 }] } },
        { segment: 'Desktop', index: 1, table: { total: 80, rows: [{ group: '/a', value: 80 }] } },
      ],
    });
    expect(computation.result.totals).toEqual([
      { measure: 'A', value: 120, segment: 'Mobile' },
      { measure: 'A', value: 80, segment: 'Desktop' },
    ]);
  });

  it('sends the time range under the MCP preset name', async () => {
    const calls: unknown[] = [];
    await computeSavedMetric.mcp?.(
      { id: 'm1', timeRange: { preset: 'past_7_days' } },
      mcpReturning({}, calls),
    );
    expect(calls).toEqual([
      { name: 'compute_metric', args: { metric_id: 'm1', time_range: 'last_7_days' } },
    ]);
  });

  it.each([
    ['today', 'today'],
    ['past_24_hours', 'last_24_hours'],
    ['yesterday', 'yesterday'],
    ['past_7_days', 'last_7_days'],
    ['past_30_days', 'last_30_days'],
    ['past_90_days', 'last_90_days'],
    ['past_year', 'last_year'],
    ['this_month', 'this_month'],
  ])('sends %s as %s', async (preset, sent) => {
    const calls: unknown[] = [];
    await computeSavedMetric.mcp?.({ id: 'm1', timeRange: { preset } }, mcpReturning({}, calls));
    expect(calls).toEqual([
      { name: 'compute_metric', args: { metric_id: 'm1', time_range: sent } },
    ]);
  });

  it('offers every preset, and only those', () => {
    expect(timeRangePresets).toEqual([
      'today',
      'past_24_hours',
      'yesterday',
      'past_7_days',
      'past_30_days',
      'past_90_days',
      'past_year',
      'this_month',
    ]);
  });

  it('sends a custom range as start and end dates', async () => {
    const calls: unknown[] = [];
    await computeSavedMetric.mcp?.(
      { id: 'm1', timeRange: { from: '2026-01-01', to: '2026-01-31' } },
      mcpReturning({}, calls),
    );
    expect(calls).toEqual([
      {
        name: 'compute_metric',
        args: { metric_id: 'm1', start_date: '2026-01-01', end_date: '2026-01-31' },
      },
    ]);
  });

  it('exit 4 with a hint for a metric the org does not have', async () => {
    await expect(
      computeSavedMetric.mcp?.({ id: 'zzz' }, mcpFailing('metric not found')),
    ).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
      message: 'No metric "zzz" in this org.',
      hint: 'Find one with fullstory analytics metrics list --search <name>.',
    });
  });

  it('keeps other tool errors as they are', async () => {
    await expect(
      computeSavedMetric.mcp?.({ id: 'zzz' }, mcpFailing('metric is not found anywhere')),
    ).rejects.toMatchObject({ message: 'metric is not found anywhere' });
  });
});

describe('computeMetricSpec', () => {
  const spec = {
    measures: [{ count: { of: { event: 'dead_click' }, aggregate: { method: 'sessions' } } }],
    time_range: { preset: 'past_30_days' },
    view: { type: 'trend' },
  };
  const result = {
    measures: [{ id: 'A', label: 'Dead clicks' }],
    rows: [
      {
        measure: 'A',
        from: '2026-12-01T00:00:00Z',
        to: '2026-12-02T00:00:00Z',
        groups: [],
        value: 5,
        partial: false,
      },
      {
        measure: 'A',
        from: '2026-12-02T00:00:00Z',
        to: '2026-12-03T00:00:00Z',
        groups: [],
        value: 2,
        partial: true,
      },
    ],
    totals: [],
  };

  it('returns the same output from MCP and REST for the same data', async () => {
    const mcpCalls: unknown[] = [];
    const restCalls: unknown[] = [];
    const { viaMcp, viaRest } = await onBoth(
      computeMetricSpec,
      spec,
      mcpReturning({ valid: true, result, query_id: 'q', query_url: 'https://x' }, mcpCalls),
      // REST emits zero values for unset fields.
      restReturning({ result: { ...result, totals: [] }, undefined_values: [] }, restCalls),
    );
    expect(viaMcp).toEqual(viaRest);
    expect(viaMcp?.result.rows[1]).toEqual({
      measure: 'A',
      from: '2026-12-02T00:00:00Z',
      to: '2026-12-03T00:00:00Z',
      groups: [],
      value: 2,
      partial: true,
    });
    expect(restCalls).toEqual([
      { method: 'POST', path: '/v3beta/analytics/metrics/compute', body: spec },
    ]);
    expect(mcpCalls).toEqual([
      {
        name: 'v2_compute_metric',
        args: {
          definition: { version: 'v0', kind: 'metric', measures: spec.measures },
          query: { time_range: spec.time_range, view: spec.view },
        },
      },
    ]);
  });

  it('keeps the undefined values from MCP and REST', async () => {
    const undefinedValues = ['A "/x"', 'A total'];
    const { viaMcp, viaRest } = await onBoth(
      computeMetricSpec,
      spec,
      mcpReturning({ valid: true, result, undefined_values: undefinedValues }),
      restReturning({ result, undefined_values: undefinedValues }),
    );
    expect(viaMcp?.undefined_values).toEqual(undefinedValues);
    expect(viaRest?.undefined_values).toEqual(undefinedValues);
  });

  it('points to a saved metric when the org has no v2 compute tool', async () => {
    const calls: unknown[] = [];
    await expect(computeMetricSpec.mcp?.(spec, mcpWithTools({}, calls))).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      message: "This org can't compute a metric from a spec yet.",
      hint: 'Compute a saved metric instead, with fullstory analytics metrics compute <id>.',
    });
    expect(calls).toEqual([expect.objectContaining({ name: 'v2_compute_metric' })]);
  });

  it('keeps each problem on one line, whatever breaks its text holds', async () => {
    const mcp = mcpReturning({
      valid: false,
      issues: [
        { path: 'view\ttype', message: 'bad red\nnext', allowed: ['a\nb'], suggestions: ['c\rd'] },
        { message: 'second' },
      ],
    });
    await expect(computeMetricSpec.mcp?.(spec, mcp)).rejects.toMatchObject({
      message:
        'Fullstory rejected the spec:\n  view type: bad red next Allowed: a b. Did you mean: c d?\n  second',
    });
  });

  it('names the path of a problem once, even when the message starts with it', async () => {
    const mcp = mcpReturning({
      valid: false,
      issues: [{ path: 'view.type', message: 'view.type: unknown view' }],
    });
    await expect(computeMetricSpec.mcp?.(spec, mcp)).rejects.toMatchObject({
      message: 'Fullstory rejected the spec:\n  view.type: unknown view',
    });
  });

  it('keeps a path that is only the start of a longer word in the message', async () => {
    const mcp = mcpReturning({
      valid: false,
      issues: [{ path: 'view', message: 'viewport is not a field' }],
    });
    await expect(computeMetricSpec.mcp?.(spec, mcp)).rejects.toMatchObject({
      message: 'Fullstory rejected the spec:\n  view: viewport is not a field',
    });
  });

  it('reports every problem of an invalid spec as an invalid spec error', async () => {
    const mcp = mcpReturning({
      valid: false,
      issues: [
        {
          code: 'unknown_event',
          path: 'measures[0].count.of.event',
          message: 'unknown event',
          suggestions: ['dead_click'],
        },
      ],
    });
    await expect(computeMetricSpec.mcp?.(spec, mcp)).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
      message: expect.stringContaining(
        'measures[0].count.of.event: unknown event Did you mean: dead_click?',
      ),
    });
  });

  it('says the spec was rejected without a list when there are no problems to list', async () => {
    await expect(
      computeMetricSpec.mcp?.(spec, mcpReturning({ valid: false })),
    ).rejects.toMatchObject(rejectedWithoutIssues);
    await expect(
      computeMetricSpec.mcp?.(spec, mcpReturning({ valid: false, issues: [] })),
    ).rejects.toMatchObject(rejectedWithoutIssues);
  });

  it('rejects fields the spec format does not have, on both backends, before any call', async () => {
    const mcpCalls: unknown[] = [];
    const restCalls: unknown[] = [];
    const bad = { ...spec, 'col\nour': 'red' };
    const expected = {
      exitCode: ExitCode.InvalidSpec,
      message: 'The spec has fields the CLI doesn\'t know: "col\\nour".',
      hint: 'Use only measures, time_range, view, segments, segment_scope, compare, show.',
    };
    await expect(computeMetricSpec.mcp?.(bad, mcpReturning({}, mcpCalls))).rejects.toMatchObject(
      expected,
    );
    await expect(computeMetricSpec.rest?.(bad, restReturning({}, restCalls))).rejects.toMatchObject(
      expected,
    );
    expect([...mcpCalls, ...restCalls]).toEqual([]);
  });

  it('keeps one REST problem per description line, each on one line', async () => {
    const rest: RestTransport = {
      request: async () => {
        throw new FullstoryError('POST failed with HTTP 400.', {
          exitCode: ExitCode.InvalidSpec,
          status: 400,
          body: { description: 'view.type:\tunknown view\nmeasures: empty' },
        });
      },
    };
    await expect(computeMetricSpec.rest?.(spec, rest)).rejects.toMatchObject({
      message: 'Fullstory rejected the spec:\n  view.type: unknown view\n  measures: empty',
    });
  });

  it('words a REST 400 that lists problems the way MCP does', async () => {
    const issues = [
      {
        code: 'unknown_event',
        path: 'measures[0].count.of.event',
        message: 'unknown event',
        suggestions: ['dead_click'],
      },
      { code: 'invalid', path: 'view.type', message: 'unknown view', allowed: ['number', 'trend'] },
    ];
    const rest: RestTransport = {
      request: async () => {
        throw new FullstoryError('POST /v3beta/analytics/metrics/compute failed with HTTP 400.', {
          exitCode: ExitCode.InvalidSpec,
          status: 400,
          body: {
            code: 'invalid_argument',
            message: 'Invalid argument provided',
            description:
              'measures[0].count.of.event: unknown event Did you mean: dead_click?\nview.type: unknown view Allowed: number, trend.',
          },
        });
      },
    };
    const viaMcp = await computeMetricSpec
      .mcp?.(spec, mcpReturning({ valid: false, issues }))
      .catch((error: unknown) => error);
    const viaRest = await computeMetricSpec.rest?.(spec, rest).catch((error: unknown) => error);
    expect(viaRest).toMatchObject({
      exitCode: ExitCode.InvalidSpec,
      message: (viaMcp as Error).message,
      hint: (viaMcp as FullstoryError).hint,
    });
    expect((viaMcp as Error).message).toBe(
      'Fullstory rejected the spec:\n  measures[0].count.of.event: unknown event Did you mean: dead_click?\n  view.type: unknown view Allowed: number, trend.',
    );
  });

  it('trims each problem line of a REST 400 and drops blank ones', async () => {
    const rest: RestTransport = {
      request: async () => {
        throw new FullstoryError('POST /x failed with HTTP 400.', {
          exitCode: ExitCode.InvalidSpec,
          status: 400,
          body: {
            code: 'invalid_argument',
            description: '  view.type: unknown view  \n\n  name: too long ',
          },
        });
      },
    };
    await expect(computeMetricSpec.rest?.(spec, rest)).rejects.toMatchObject({
      message: 'Fullstory rejected the spec:\n  view.type: unknown view\n  name: too long',
    });
  });

  it('keeps a REST error other than 400 as it is, even with a description', async () => {
    const original = new FullstoryError('POST /x failed with HTTP 500.', {
      exitCode: ExitCode.Retryable,
      status: 500,
      body: { code: 'internal', description: 'view.type: unknown view' },
    });
    const rest: RestTransport = {
      request: async () => {
        throw original;
      },
    };
    await expect(computeMetricSpec.rest?.(spec, rest)).rejects.toBe(original);
  });

  it('keeps a REST 400 without a list of problems as it is', async () => {
    const original = new FullstoryError('POST /x failed with HTTP 400. bad', {
      exitCode: ExitCode.InvalidSpec,
      status: 400,
      body: { code: 'invalid_argument', message: 'bad' },
    });
    const rest: RestTransport = {
      request: async () => {
        throw original;
      },
    };
    await expect(computeMetricSpec.rest?.(spec, rest)).rejects.toBe(original);
  });
});

describe('fromGetMetricTool', () => {
  it('maps get_metric output, as the tool returns it', () => {
    const list = fromGetMetricTool({
      metrics: [
        {
          created_at: '2026-12-09T21:03:52Z',
          created_by: 'jeff@example.com',
          last_updated_at: '2026-12-09T21:04:46Z',
          last_updated_by: 'jeff@example.com',
          measures: [{ description: 'count of events\nany activity\n', id: 'A', type: 'metric' }],
          metric_id: 'metric-1',
          name: 'Test Alert',
        },
      ],
      total_matched: 42,
    });
    expect(list).toEqual({
      metrics: [
        {
          metric_id: 'metric-1',
          name: 'Test Alert',
          created_by: 'jeff@example.com',
          created_at: '2026-12-09T21:03:52Z',
          updated_by: 'jeff@example.com',
          updated_at: '2026-12-09T21:04:46Z',
          measures: [{ id: 'A', type: 'metric', summary: 'count of events\nany activity' }],
          segments: [],
        },
      ],
      total: 42,
    });
  });
});

describe('list totals', () => {
  it('reports the row count when the tool sends no total_matched', () => {
    expect(fromGetMetricTool({ metrics: [{ metric_id: 'm1' }, { metric_id: 'm2' }] }).total).toBe(
      2,
    );
    expect(
      fromGetSegmentTool({ segments: [{ segment_id: 's1' }, { segment_id: 's2' }] }).total,
    ).toBe(2);
  });
});

describe('getMetric', () => {
  it('returns the saved metric as one spec from v2_get_metric', async () => {
    const calls: unknown[] = [];
    const metric = await getMetric.mcp?.(
      { id: 'm1' },
      mcpWithTools(
        {
          v2_get_metric: {
            valid: true,
            metric_id: 'm1',
            metric_url: 'https://app.example/m1',
            name: 'Dead clicks',
            definition: { version: 'v0', kind: 'metric', measures: [{ count: {} }] },
            query: { time_range: { preset: 'past_7_days' }, view: { type: 'trend' } },
          },
        },
        calls,
      ),
    );
    expect(metric).toEqual({
      metric_id: 'm1',
      metric_url: 'https://app.example/m1',
      name: 'Dead clicks',
      spec: {
        measures: [{ count: {} }],
        time_range: { preset: 'past_7_days' },
        view: { type: 'trend' },
      },
      valid: true,
    });
    expect(calls).toEqual([{ name: 'v2_get_metric', args: { id: 'm1' } }]);
  });

  it('keeps valid: false and the issues from v2_get_metric', async () => {
    const metric = await getMetric.mcp?.(
      { id: 'm1' },
      mcpWithTools({
        v2_get_metric: {
          valid: false,
          metric_id: 'm1',
          query: { view: { type: 'trend' } },
          issues: [{ message: 'custom code' }],
        },
      }),
    );
    expect(metric).toMatchObject({ valid: false, issues: [{ message: 'custom code' }] });
  });

  it('builds the spec from the query when the definition is missing', async () => {
    const metric = await getMetric.mcp?.(
      { id: 'm1' },
      mcpWithTools({
        v2_get_metric: { valid: true, metric_id: 'm1', query: { view: { type: 'trend' } } },
      }),
    );
    expect(metric?.spec).toEqual({ view: { type: 'trend' } });
  });

  it('falls back to get_metric, without a spec, when the org has no v2 tools', async () => {
    const calls: unknown[] = [];
    const metric = await getMetric.mcp?.(
      { id: 'm1' },
      mcpWithTools({ get_metric: { metrics: [{ metric_id: 'm1', name: 'Checkout' }] } }, calls),
    );
    expect(metric).toEqual({
      metric_id: 'm1',
      name: 'Checkout',
      valid: false,
      issues: [{ code: 'unsupported', message: "This org can't show the spec yet." }],
    });
    expect(calls).toEqual([
      { name: 'v2_get_metric', args: { id: 'm1' } },
      { name: 'get_metric', args: { id: 'm1' } },
    ]);
  });

  it('exit 4 with a hint for a metric the org does not have', async () => {
    const notFound = {
      exitCode: ExitCode.InvalidSpec,
      message: 'No metric "zzz" in this org.',
      hint: 'Find one with fullstory analytics metrics list --search <name>.',
    };
    await expect(
      getMetric.mcp?.({ id: 'zzz' }, mcpFailing('metric zzz: NotFound')),
    ).rejects.toMatchObject(notFound);
    // The same words after the gRPC prefix the server may forward.
    await expect(
      getMetric.mcp?.(
        { id: 'zzz' },
        mcpFailing('rpc error: code = NotFound desc = metric zzz: NotFound'),
      ),
    ).rejects.toMatchObject(notFound);
    // The v1 fallback finds nothing.
    await expect(
      getMetric.mcp?.({ id: 'zzz' }, mcpWithTools({ get_metric: { metrics: [] } })),
    ).rejects.toMatchObject(notFound);
  });

  it('exit 3 for a metric you cannot see', async () => {
    await expect(
      getMetric.mcp?.({ id: 'zzz' }, mcpFailing('metric zzz: PermissionDenied')),
    ).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      message: 'You don\'t have access to metric "zzz".',
      hint: 'Ask an admin of the org for access, or use another org.',
    });
  });

  it('keeps a not-found error about another metric as it is', async () => {
    await expect(
      getMetric.mcp?.({ id: 'zzz' }, mcpFailing('metric other: NotFound')),
    ).rejects.toMatchObject({ exitCode: ExitCode.InvalidSpec, message: 'metric other: NotFound' });
  });

  it('a spec from get passes the field check', () => {
    const spec = fromV2Spec(
      { version: 'v0', kind: 'metric', measures: [] },
      { time_range: {}, view: {} },
    );
    expect(() => toV2Arguments(spec)).not.toThrow();
  });
});

describe('createMetric', () => {
  const spec = { measures: [], time_range: { preset: 'past_7_days' }, view: { type: 'number' } };

  it('saves the spec with v2_build_metric', async () => {
    const calls: unknown[] = [];
    const created = await createMetric.mcp?.(
      { spec, name: 'Mine' },
      mcpWithTools({ v2_build_metric: { valid: true, metric_id: 'm9', metric_url: 'u' } }, calls),
    );
    expect(created).toEqual({ metric_id: 'm9', metric_url: 'u' });
    expect(calls).toEqual([
      {
        name: 'v2_build_metric',
        args: {
          definition: { version: 'v0', kind: 'metric', measures: [] },
          query: { time_range: spec.time_range, view: spec.view },
          name: 'Mine',
        },
      },
    ]);
  });

  it('reports an invalid spec without saving', async () => {
    const mcp = mcpWithTools({
      v2_build_metric: { valid: false, issues: [{ path: 'view', message: 'unknown view' }] },
    });
    await expect(createMetric.mcp?.({ spec }, mcp)).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
    });
  });

  it('keeps each problem of a rejected spec on one line', async () => {
    const mcp = mcpWithTools({
      v2_build_metric: { valid: false, issues: [{ path: 'view', message: 'bad\nview' }] },
    });
    await expect(createMetric.mcp?.({ spec }, mcp)).rejects.toMatchObject({
      message: 'Fullstory rejected the spec:\n  view: bad view',
    });
  });

  it('says the spec was rejected without a list when there are no problems to list', async () => {
    await expect(
      createMetric.mcp?.({ spec }, mcpWithTools({ v2_build_metric: { valid: false } })),
    ).rejects.toMatchObject(rejectedWithoutIssues);
  });

  it('points to the question form when the org has no v2 tools, without saving twice', async () => {
    const calls: unknown[] = [];
    await expect(createMetric.mcp?.({ spec }, mcpWithTools({}, calls))).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      message: "This org can't save a metric from a spec yet.",
      hint: 'Describe the metric in words instead, with fullstory analytics metrics create "<question>" --type <type>.',
    });
    expect(calls).toEqual([expect.objectContaining({ name: 'v2_build_metric' })]);
  });

  it('never runs in compare mode, since it saves', () => {
    expect(createMetric.readOnly).toBe(false);
  });
});

describe('buildMetric', () => {
  it('maps build_metric output into the create shape', async () => {
    const built = await buildMetric.mcp?.(
      { question: 'checkouts', type: 'trend' },
      mcpWithTools({
        build_metric: {
          metric_id: 'm2',
          metric_url: 'u',
          metric_name: 'Checkouts',
          output_type: 'trend',
          warnings: ['w'],
        },
      }),
    );
    expect(built).toEqual({ metric_id: 'm2', metric_url: 'u', name: 'Checkouts', warnings: ['w'] });
  });

  it('sends a custom range and the segments', async () => {
    const calls: unknown[] = [];
    await buildMetric.mcp?.(
      {
        question: 'checkouts',
        type: 'trend',
        timeRange: { from: '2026-01-01', to: '2026-01-31' },
        segments: ['s1', 's2'],
      },
      mcpReturning({}, calls),
    );
    expect(calls).toEqual([
      {
        name: 'build_metric',
        args: {
          query: 'checkouts',
          output_type: 'trend',
          start_date: '2026-01-01',
          end_date: '2026-01-31',
          segment_ids: ['s1', 's2'],
        },
      },
    ]);
  });

  it('sends the name and description as metric_name and metric_description', async () => {
    const calls: unknown[] = [];
    await buildMetric.mcp?.(
      { question: 'checkouts', type: 'trend', name: 'N', description: 'D' },
      mcpReturning({}, calls),
    );
    expect(calls).toEqual([
      {
        name: 'build_metric',
        args: {
          query: 'checkouts',
          output_type: 'trend',
          metric_name: 'N',
          metric_description: 'D',
        },
      },
    ]);
  });

  it('gives the model three minutes', async () => {
    const options: unknown[] = [];
    await buildMetric.mcp?.({ question: 'checkouts', type: 'trend' }, mcpRecordingOptions(options));
    expect(options).toEqual([{ timeoutMs: 180_000 }]);
  });

  it('never runs in compare mode, since it saves', () => {
    expect(buildMetric.readOnly).toBe(false);
  });
});

describe('getSegment', () => {
  it('returns the filter from v2_get_segment', async () => {
    const segment = await getSegment.mcp?.(
      { id: 's1' },
      mcpWithTools({ v2_get_segment: { valid: true, segment_id: 's1', filter: { did: [] } } }),
    );
    expect(segment).toEqual({ segment_id: 's1', filter: { did: [] }, valid: true });
  });

  it('keeps what the filter leaves out', async () => {
    const segment = await getSegment.mcp?.(
      { id: 's1' },
      mcpWithTools({
        v2_get_segment: { valid: false, segment_id: 's1', issues: [{ message: 'custom code' }] },
      }),
    );
    expect(segment).toEqual({
      segment_id: 's1',
      valid: false,
      issues: [{ message: 'custom code' }],
    });
  });

  it('gives issue paths from the filter shown', async () => {
    const segment = await getSegment.mcp?.(
      { id: 's1' },
      mcpWithTools({
        v2_get_segment: {
          valid: false,
          segment_id: 's1',
          issues: [{ path: 'definition.filter.user[0]', message: 'no v0 equivalent' }],
        },
      }),
    );
    expect(segment?.issues).toEqual([{ path: 'user[0]', message: 'no v0 equivalent' }]);
  });

  it('falls back to get_segment, without a filter, when the org has no v2 tools', async () => {
    const segment = await getSegment.mcp?.(
      { id: 's1' },
      mcpWithTools({
        get_segment: {
          segments: [
            { segment_id: 's1', name: 'Buyers', description: 'Bought twice', segment_url: 'u' },
          ],
        },
      }),
    );
    expect(segment).toEqual({
      segment_id: 's1',
      segment_url: 'u',
      name: 'Buyers',
      description: 'Bought twice',
      valid: false,
      issues: [{ code: 'unsupported', message: "This org can't show the filter yet." }],
    });
  });

  it('exit 4 with a hint for a segment the org does not have', async () => {
    const notFound = {
      exitCode: ExitCode.InvalidSpec,
      message: 'No segment "zzz" in this org.',
      hint: 'Find one with fullstory analytics segments list --search <name>.',
    };
    await expect(
      getSegment.mcp?.({ id: 'zzz' }, mcpFailing('segment zzz: NotFound')),
    ).rejects.toMatchObject(notFound);
    await expect(
      getSegment.mcp?.({ id: 'zzz' }, mcpFailing('segment "zzz" not found')),
    ).rejects.toMatchObject(notFound);
    // get_segment quotes the ID as Go does, which differs from JSON for some characters.
    await expect(
      getSegment.mcp?.({ id: 'a\u00a0b' }, mcpFailing('segment "a\\u00a0b" not found')),
    ).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
      message: 'No segment "a\\u00a0b" in this org.',
    });
    await expect(
      getSegment.mcp?.({ id: 'zzz' }, mcpWithTools({ get_segment: { segments: [] } })),
    ).rejects.toMatchObject(notFound);
  });

  it('exit 3 for a segment you cannot see', async () => {
    await expect(
      getSegment.mcp?.({ id: 'zzz' }, mcpFailing('segment zzz: PermissionDenied')),
    ).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      message: 'You don\'t have access to segment "zzz".',
    });
  });
});

describe('listSegments', () => {
  it('sends --mine as owned', async () => {
    const calls: unknown[] = [];
    await listSegments.mcp?.({ mine: true, limit: 5 }, mcpReturning({ segments: [] }, calls));
    expect(calls).toEqual([{ name: 'get_segment', args: { owned: true, limit: 5 } }]);
  });

  it('sends --offset', async () => {
    const calls: unknown[] = [];
    await listSegments.mcp?.({ offset: 5 }, mcpReturning({ segments: [] }, calls));
    expect(calls).toEqual([{ name: 'get_segment', args: { offset: 5 } }]);
  });

  it('keeps starred', async () => {
    const list = await listSegments.mcp?.(
      {},
      mcpReturning({
        segments: [
          { segment_id: 's1', starred: true },
          { segment_id: 's2', starred: false },
        ],
      }),
    );
    expect(list?.segments).toEqual([
      { segment_id: 's1', starred: true },
      { segment_id: 's2', starred: false },
    ]);
  });
});

describe('a bad --search pattern', () => {
  const lists = [
    ['metrics list', listMetrics],
    ['segments list', listSegments],
  ] as const;

  it.each(lists)('is a usage error on %s, with or without the gRPC prefix', async (_, list) => {
    for (const text of [
      'rpc error: code = InvalidArgument desc = invalid regex "(\\\\d"',
      'invalid regex "(\\\\d"',
    ]) {
      await expect(
        (list as Capability<{ search: string }, unknown>).mcp?.(
          { search: '(\\d' },
          mcpFailing(text),
        ),
      ).rejects.toMatchObject({
        exitCode: ExitCode.Usage,
        message: '--search "(\\\\d" isn\'t a valid regular expression.',
        hint: 'Escape special characters with a backslash.',
      });
    }
  });

  it.each(lists)(
    'is a usage error on %s when Go quotes the pattern differently',
    async (_, list) => {
      // Go writes a no-break space or a control character as an escape that JSON doesn't use.
      for (const [search, text] of [
        ['a\u00a0(', 'invalid regex "a\\u00a0("'],
        ['a\u0001(', 'rpc error: code = InvalidArgument desc = invalid regex "a\\x01("'],
      ] as const) {
        await expect(
          (list as Capability<{ search: string }, unknown>).mcp?.({ search }, mcpFailing(text)),
        ).rejects.toMatchObject({ exitCode: ExitCode.Usage });
      }
    },
  );

  it.each(lists)('keeps other errors on %s as they are', async (_, list) => {
    for (const text of ['rpc error: code = Internal desc = boom', 'invalid regex "(\\\\d" here']) {
      await expect(
        (list as Capability<{ search: string }, unknown>).mcp?.(
          { search: '(\\d' },
          mcpFailing(text),
        ),
      ).rejects.toMatchObject({ exitCode: ExitCode.InvalidSpec, message: text });
    }
  });
});

describe('buildSegment', () => {
  it('maps build_segment output into the create shape', async () => {
    const calls: unknown[] = [];
    const built = await buildSegment.mcp?.(
      { question: 'buyers', name: 'B' },
      mcpWithTools(
        {
          build_segment: {
            segment_id: 's2',
            segment_url: 'u',
            segment_name: 'Buyers',
            segment_description: 'People who bought',
          },
        },
        calls,
      ),
    );
    expect(built).toEqual({
      segment_id: 's2',
      segment_url: 'u',
      name: 'Buyers',
      description: 'People who bought',
    });
    expect(calls).toEqual([{ name: 'build_segment', args: { query: 'buyers', name: 'B' } }]);
  });

  it('gives the model three minutes', async () => {
    const options: unknown[] = [];
    await buildSegment.mcp?.({ question: 'buyers' }, mcpRecordingOptions(options));
    expect(options).toEqual([{ timeoutMs: 180_000 }]);
  });

  it('never runs in compare mode, since it saves', () => {
    expect(buildSegment.readOnly).toBe(false);
  });
});

describe('createSegment', () => {
  it('saves the filter with v2_build_segment', async () => {
    const calls: unknown[] = [];
    const created = await createSegment.mcp?.(
      { filter: { did: [] }, description: 'd' },
      mcpWithTools({ v2_build_segment: { valid: true, segment_id: 's9' } }, calls),
    );
    expect(created).toEqual({ segment_id: 's9' });
    expect(calls).toEqual([
      { name: 'v2_build_segment', args: { filter: { did: [] }, description: 'd' } },
    ]);
  });

  it('reports an invalid filter as an invalid spec error', async () => {
    const mcp = mcpWithTools({
      v2_build_segment: { valid: false, issues: [{ path: 'did', message: 'unknown event' }] },
    });
    await expect(createSegment.mcp?.({ filter: { did: [] } }, mcp)).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
      message: 'Fullstory rejected the filter:\n  did: unknown event',
    });
  });

  it('keeps each problem of a rejected filter on one line', async () => {
    const mcp = mcpWithTools({
      v2_build_segment: { valid: false, issues: [{ path: 'did', message: 'unknown\r\nevent' }] },
    });
    await expect(createSegment.mcp?.({ filter: { did: [] } }, mcp)).rejects.toMatchObject({
      message: 'Fullstory rejected the filter:\n  did: unknown  event',
    });
  });

  it('says the filter was rejected without a list when there are no problems to list', async () => {
    await expect(
      createSegment.mcp?.(
        { filter: { did: [] } },
        mcpWithTools({ v2_build_segment: { valid: false } }),
      ),
    ).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
      message: 'Fullstory rejected the filter without saying why.',
      hint: 'Check the filter and run it again.',
    });
  });

  it('never runs in compare mode, since it saves', () => {
    expect(createSegment.readOnly).toBe(false);
  });
});

describe('spec problems from the v2 tools', () => {
  const spec = { measures: [], time_range: { preset: 'past_7_days' }, view: { type: 'number' } };
  const splitIssues = [
    {
      code: 'unknown_enum',
      path: 'query.view.type',
      message: 'unknown view type',
      allowed: ['number', 'trend', 'breakdown'],
      allowed_omitted: 4,
    },
    { code: 'required', path: 'definition.measures[0].count.of', message: 'is required' },
  ];
  const restLines =
    'view.type: unknown view type Allowed: number, trend, breakdown, and 4 more.\nmeasures[0].count.of: is required';

  function restRejecting(description: string): RestTransport {
    return {
      request: async () => {
        throw new FullstoryError('POST /v3beta/analytics/metrics/compute failed with HTTP 400.', {
          exitCode: ExitCode.InvalidSpec,
          status: 400,
          body: { code: 'invalid_argument', message: 'Invalid argument provided', description },
        });
      },
    };
  }

  it('names fields of the flat spec and counts cut values, as REST does', async () => {
    const viaMcp = await computeMetricSpec
      .mcp?.(spec, mcpReturning({ valid: false, issues: splitIssues }))
      .catch((error: unknown) => error);
    const viaRest = await computeMetricSpec
      .rest?.(spec, restRejecting(restLines))
      .catch((error: unknown) => error);
    expect((viaMcp as Error).message).toBe(
      `Fullstory rejected the spec:\n${restLines
        .split('\n')
        .map(line => `  ${line}`)
        .join('\n')}`,
    );
    expect(viaRest).toMatchObject({
      exitCode: (viaMcp as FullstoryError).exitCode,
      message: (viaMcp as Error).message,
      hint: (viaMcp as FullstoryError).hint,
    });
  });

  it('drops a REST path the message already starts with, as MCP does', async () => {
    const viaMcp = await computeMetricSpec
      .mcp?.(
        spec,
        mcpReturning({
          valid: false,
          issues: [
            { path: 'query.show', message: 'show needs at least one measure id' },
            { path: 'query', message: 'query is required to compile' },
            { path: 'query.view', message: 'viewport is not a field' },
            { path: 'view', message: 'view: odd' },
          ],
        }),
      )
      .catch((error: unknown) => error);
    const viaRest = await computeMetricSpec
      .rest?.(
        spec,
        restRejecting(
          [
            'show: show needs at least one measure id',
            'query: query is required to compile',
            'view: viewport is not a field',
            'view: view: odd',
          ].join('\n'),
        ),
      )
      .catch((error: unknown) => error);
    expect((viaMcp as Error).message).toBe(
      [
        'Fullstory rejected the spec:',
        '  show needs at least one measure id',
        '  query is required to compile',
        '  view: viewport is not a field',
        '  view: odd',
      ].join('\n'),
    );
    expect(viaRest).toMatchObject({
      exitCode: (viaMcp as FullstoryError).exitCode,
      message: (viaMcp as Error).message,
      hint: (viaMcp as FullstoryError).hint,
    });
  });

  it('keeps a REST line with no path as it is', async () => {
    await expect(
      computeMetricSpec.rest?.(spec, restRejecting('filter is empty\nsee docs: see docs first')),
    ).rejects.toMatchObject({
      message: 'Fullstory rejected the spec:\n  filter is empty\n  see docs: see docs first',
    });
  });

  it('says nothing more when no allowed value was cut', async () => {
    const mcp = mcpReturning({
      valid: false,
      issues: [{ path: 'view.type', message: 'bad', allowed: ['number'], allowed_omitted: 0 }],
    });
    await expect(computeMetricSpec.mcp?.(spec, mcp)).rejects.toMatchObject({
      message: 'Fullstory rejected the spec:\n  view.type: bad Allowed: number.',
    });
  });

  it('strips one leading prefix only, the way REST does', async () => {
    const mcp = mcpReturning({
      valid: false,
      issues: [
        { path: 'definition.query.x', message: 'a' },
        { path: 'segments[0].query.y', message: 'b' },
      ],
    });
    await expect(computeMetricSpec.mcp?.(spec, mcp)).rejects.toMatchObject({
      message: 'Fullstory rejected the spec:\n  query.x: a\n  segments[0].query.y: b',
    });
  });

  it('names fields of the flat spec when create rejects it', async () => {
    const mcp = mcpWithTools({ v2_build_metric: { valid: false, issues: splitIssues } });
    await expect(createMetric.mcp?.({ spec }, mcp)).rejects.toMatchObject({
      message: `Fullstory rejected the spec:\n${restLines
        .split('\n')
        .map(line => `  ${line}`)
        .join('\n')}`,
    });
  });

  it('names fields of the flat spec in what get says it leaves out', async () => {
    const metric = await getMetric.mcp?.(
      { id: 'm1' },
      mcpWithTools({
        v2_get_metric: {
          valid: false,
          metric_id: 'm1',
          query: { view: { type: 'trend' } },
          issues: [
            { code: 'not_representable', path: 'query.view.every', message: 'no v0 equivalent' },
            { code: 'not_representable', path: 'definition.measures[0]', message: 'custom' },
          ],
        },
      }),
    );
    expect(metric?.issues).toEqual([
      { code: 'not_representable', path: 'view.every', message: 'no v0 equivalent' },
      { code: 'not_representable', path: 'measures[0]', message: 'custom' },
    ]);
  });

  it('names fields of the filter file when segment create rejects it', async () => {
    const mcp = mcpWithTools({
      v2_build_segment: {
        valid: false,
        issues: [
          { path: 'definition.filter.did[0].of.event', message: 'unknown event' },
          { path: 'definition.filter', message: 'filter is empty' },
        ],
      },
    });
    await expect(createSegment.mcp?.({ filter: { did: [] } }, mcp)).rejects.toMatchObject({
      message:
        'Fullstory rejected the filter:\n  did[0].of.event: unknown event\n  filter is empty',
    });
  });

  it('names fields of the filter in what segment get says it leaves out', async () => {
    const segment = await getSegment.mcp?.(
      { id: 's1' },
      mcpWithTools({
        v2_get_segment: {
          valid: false,
          segment_id: 's1',
          issues: [{ path: 'definition.filter.user[0]', message: 'custom' }],
        },
      }),
    );
    expect(segment?.issues).toEqual([{ path: 'user[0]', message: 'custom' }]);
  });
});

describe('owner text and generated summaries', () => {
  it('keeps a segment summary apart from its description', () => {
    const list = fromGetSegmentTool({
      segments: [
        {
          segment_id: 's1',
          description: 'People our sales team owns',
          segment_description: ' Users who did Purchase\n',
        },
        { segment_id: 's2', segment_description: 'Users who visited /pricing' },
      ],
    });
    expect(list.segments).toEqual([
      {
        segment_id: 's1',
        description: 'People our sales team owns',
        summary: 'Users who did Purchase',
      },
      { segment_id: 's2', summary: 'Users who visited /pricing' },
    ]);
  });

  it('keeps the summary apart on the segment get fallback', async () => {
    const segment = await getSegment.mcp?.(
      { id: 's2' },
      mcpWithTools({
        get_segment: { segments: [{ segment_id: 's2', segment_description: 'Visited /pricing' }] },
      }),
    );
    expect(segment).toEqual({
      segment_id: 's2',
      summary: 'Visited /pricing',
      ...unsupportedFilter,
    });
  });

  it('keeps metric, measure and segment summaries apart in metrics list', () => {
    const list = fromGetMetricTool({
      metrics: [
        {
          metric_id: 'm1',
          description: 'Owner note',
          metric_description: 'Count of sessions\n',
          measures: [{ id: 'A', type: 'metric', description: 'count of events' }],
          segments: [{ segment_id: 's1', name: 'Buyers', segment_description: 'Did Purchase' }],
        },
      ],
    });
    expect(list.metrics).toEqual([
      {
        metric_id: 'm1',
        description: 'Owner note',
        summary: 'Count of sessions',
        measures: [{ id: 'A', type: 'metric', summary: 'count of events' }],
        segments: [{ segment_id: 's1', name: 'Buyers', summary: 'Did Purchase' }],
      },
    ]);
  });

  it('keeps the summary apart on the metric get fallback', async () => {
    const metric = await getMetric.mcp?.(
      { id: 'm1' },
      mcpWithTools({ get_metric: { metrics: [{ metric_id: 'm1', metric_description: 'Sum' }] } }),
    );
    expect(metric).toEqual({
      metric_id: 'm1',
      summary: 'Sum',
      valid: false,
      issues: [{ code: 'unsupported', message: "This org can't show the spec yet." }],
    });
  });
});

const unsupportedFilter = {
  valid: false,
  issues: [{ code: 'unsupported', message: "This org can't show the filter yet." }],
};

describe('buildSegment', () => {
  it('maps a preset to the name build_segment takes', async () => {
    const calls: unknown[] = [];
    await buildSegment.mcp?.(
      { question: 'rage clickers', timeRange: { preset: 'past_7_days' } },
      mcpWithTools({ build_segment: { segment_id: 's1' } }, calls),
    );
    expect(calls).toEqual([
      { name: 'build_segment', args: { query: 'rage clickers', time_range: 'last_7_days' } },
    ]);
  });
});
