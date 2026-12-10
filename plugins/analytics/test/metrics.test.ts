import {
  type Capability,
  ExitCode,
  type McpTransport,
  type RestTransport,
} from '@fullstory/cli-core';
import { describe, expect, it } from 'vitest';
import {
  computeMetricSpec,
  computeSavedMetric,
  fromComputeMetricTool,
  fromGetMetricTool,
  type MetricComputation,
  toV2Arguments,
} from '../src/capabilities/metrics.ts';

function mcpReturning(structured: unknown, calls: unknown[] = []): McpTransport {
  return {
    callTool: async (name, args) => {
      calls.push({ name, args });
      return { structured, text: JSON.stringify(structured) };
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
      metric: { id: 'nQ56hnS3rvT4', url: staging.metric_url },
      measures: [{ id: 'A' }],
      rows: [
        { measure: 'A', from: '2026-12-04', groups: [], value: 0 },
        { measure: 'A', from: '2026-12-05', groups: [], value: 144 },
      ],
      totals: [],
      undefined_values: [],
    });
  });

  it('maps a single number and a table with its total', () => {
    expect(
      fromComputeMetricTool({ single: { value: 42, comparison: { value: 40 } } }).rows,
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
    expect(table.rows.map(row => row.groups)).toEqual([['/home'], ['/cart']]);
    expect(table.totals).toEqual([{ measure: 'A', value: 10 }]);
  });

  it('labels rows with their segment when the metric compares segments', () => {
    const computation = fromComputeMetricTool({
      segments: [
        { segment: { name: 'Mobile' }, index: 0, single: { value: 1 } },
        { segment: { name: 'Desktop' }, index: 1, single: { value: 2 } },
      ],
    });
    expect(computation.rows.map(row => [row.segment, row.value])).toEqual([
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
    expect(viaMcp?.rows[1]).toEqual({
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
          id: 'nQ56hnS3rvT4',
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
