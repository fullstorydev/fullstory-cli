import {
  type Capability,
  ExitCode,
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
  type MetricComputation,
  toV2Arguments,
} from '../src/capabilities/metrics.ts';
import { buildSegment, createSegment, getSegment } from '../src/capabilities/segments.ts';

function mcpReturning(structured: unknown, calls: unknown[] = []): McpTransport {
  return {
    callTool: async (name, args) => {
      calls.push({ name, args });
      return { structured, text: JSON.stringify(structured) };
    },
  };
}

/** Answers per tool. A tool missing from the map is hidden for the org, as a flag would hide it. */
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
  it('maps a trend from compute_metric, as staging returns it', () => {
    const staging = {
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
      metric_id: 'nQ56hnS3rvT4',
      metric_url: 'https://app.staging.fullstory.com/ui/x/metrics/details/nQ56hnS3rvT4',
    };
    expect(fromComputeMetricTool(staging)).toEqual<MetricComputation>({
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
          { group: ['/home'], value: 7 },
          { group: ['/cart'], value: 3 },
        ],
      },
    });
    expect(table.result.rows.map(row => row.groups)).toEqual([['/home'], ['/cart']]);
    expect(table.result.totals).toEqual([{ measure: 'A', value: 10 }]);
  });

  it('labels rows with their segment when the metric compares segments', () => {
    const computation = fromComputeMetricTool({
      segments: [
        { segment: { name: 'Mobile' }, index: 0, single: { value: 1 } },
        { segment: { name: 'Desktop' }, index: 1, single: { value: 2 } },
      ],
    });
    expect(computation.result.rows.map(row => [row.segment, row.value])).toEqual([
      ['Mobile', 1],
      ['Desktop', 2],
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

  it('rejects fields the spec format does not have', () => {
    expect(() => toV2Arguments({ ...spec, colour: 'red' })).toThrow('colour');
  });
});

describe('fromGetMetricTool', () => {
  it('maps get_metric output, as staging returns it', () => {
    const list = fromGetMetricTool({
      metrics: [
        {
          created_at: '2026-12-09T21:03:52Z',
          created_by: 'jeff@example.com',
          last_updated_at: '2026-12-09T21:04:46Z',
          last_updated_by: 'jeff@example.com',
          measures: [{ description: 'count of events\nany activity\n', id: 'A', type: 'metric' }],
          metric_id: 'nQ56hnS3rvT4',
          name: 'Test Alert',
        },
      ],
      total_matched: 29668,
    });
    expect(list).toEqual({
      metrics: [
        {
          metric_id: 'nQ56hnS3rvT4',
          name: 'Test Alert',
          created_by: 'jeff@example.com',
          created_at: '2026-12-09T21:03:52Z',
          updated_by: 'jeff@example.com',
          updated_at: '2026-12-09T21:04:46Z',
          measures: [{ id: 'A', type: 'metric', description: 'count of events\nany activity' }],
          segments: [],
        },
      ],
      total: 29668,
    });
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

  it('falls back to get_metric, without a spec, when the org has no v2 tools', async () => {
    const calls: unknown[] = [];
    const metric = await getMetric.mcp?.(
      { id: 'm1' },
      mcpWithTools({ get_metric: { metrics: [{ metric_id: 'm1', name: 'Checkout' }] } }, calls),
    );
    expect(metric).toEqual({ metric_id: 'm1', name: 'Checkout' });
    expect(calls).toEqual([
      { name: 'v2_get_metric', args: { id: 'm1' } },
      { name: 'get_metric', args: { id: 'm1' } },
    ]);
  });

  it('a spec from get computes as it is', () => {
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

  it('points to the question form when the org has no v2 tools', async () => {
    await expect(createMetric.mcp?.({ spec }, mcpWithTools({}))).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      message: "This org can't save a metric from a spec yet.",
    });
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
        get_segment: { segments: [{ segment_id: 's1', name: 'Buyers', segment_url: 'u' }] },
      }),
    );
    expect(segment).toEqual({ segment_id: 's1', segment_url: 'u', name: 'Buyers' });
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
});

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
