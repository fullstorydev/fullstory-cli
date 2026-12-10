import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type FakeFullstory,
  type McpRequest,
  startFakeFullstory,
} from '../../core/test/support/fake-fullstory.ts';
import { errorOf, runCli } from './support/run.ts';

let configDir: string;
let fake: FakeFullstory;
const toolCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
const restCalls: string[] = [];

const v3Result = {
  measures: [{ id: 'A', label: 'Sessions' }],
  rows: [{ measure: 'A', from: '', to: '', groups: [], value: 12, partial: false }],
  totals: [],
};

function tool(request: McpRequest): unknown {
  if (request.method !== 'tools/call') return {};
  const name = request.params?.name ?? '';
  const args = request.params?.arguments ?? {};
  toolCalls.push({ name, args });
  const structured =
    name === 'compute_metric'
      ? { metric_id: args.metric_id, metric_url: 'https://app.example/m', single: { value: 12 } }
      : name === 'v2_compute_metric'
        ? { valid: true, result: v3Result, query_url: 'https://app.example/q' }
        : name === 'get_metric'
          ? { metrics: [{ metric_id: 'm1', name: 'Checkout' }], total_matched: 1 }
          : {};
  return {
    content: [{ type: 'text', text: JSON.stringify(structured) }],
    structuredContent: structured,
  };
}

beforeEach(async () => {
  configDir = mkdtempSync(join(tmpdir(), 'fullstory-cli-analytics-'));
  toolCalls.length = 0;
  restCalls.length = 0;
  fake = await startFakeFullstory({
    orgs: ['o-1-na1', 'o-2-na1'],
    mcp: tool,
    route: request => {
      restCalls.push(`${request.method} ${request.path}`);
      if (request.path === '/v3beta/analytics/metrics/compute') {
        return { status: 200, body: { result: v3Result, undefined_values: [] } };
      }
      return undefined;
    },
  });
});

afterEach(async () => {
  await fake.close();
  rmSync(configDir, { recursive: true, force: true });
});

function fullstory(args: string[], env: Record<string, string> = {}, stdin?: string) {
  return runCli(
    args,
    {
      FULLSTORY_CONFIG_DIR: configDir,
      FULLSTORY_API_URL: fake.url,
      FULLSTORY_API_KEY: 'na1.key',
      ...env,
    },
    stdin,
  );
}

const spec = {
  measures: [{ count: { of: { event: 'any' }, aggregate: { method: 'sessions' } } }],
  time_range: { preset: 'past_7_days' },
  view: { type: 'number' },
};

describe('analytics metrics compute', () => {
  it('computes a saved metric on MCP with the API key', async () => {
    const result = await fullstory([
      'analytics',
      'metrics',
      'compute',
      'm1',
      '--time-range',
      'past_30_days',
    ]);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      metric: { id: 'm1', url: 'https://app.example/m' },
      measures: [{ id: 'A' }],
      rows: [{ measure: 'A', groups: [], value: 12 }],
      totals: [],
      undefined_values: [],
    });
    expect(toolCalls).toEqual([
      { name: 'compute_metric', args: { metric_id: 'm1', time_range: 'last_30_days' } },
    ]);
    expect(fake.mcpHeaders.at(-1)?.authorization).toBe('Bearer na1.key');
    expect(fake.mcpHeaders.at(-1)?.['user-agent']).toMatch(/^fullstory-cli\//);
  });

  it('gives the same output for a spec on MCP and on REST', async () => {
    const file = join(configDir, 'spec.json');
    writeFileSync(file, JSON.stringify(spec));
    const viaMcp = await fullstory(['analytics', 'metrics', 'compute', '--file', file]);
    const viaRest = await fullstory(['analytics', 'metrics', 'compute', '--file', file], {
      FULLSTORY_BACKEND: 'rest',
    });
    expect(viaMcp.status).toBe(0);
    expect(viaRest.status).toBe(0);
    expect(JSON.parse(viaMcp.stdout)).toEqual(JSON.parse(viaRest.stdout));
    expect(toolCalls.map(call => call.name)).toEqual(['v2_compute_metric']);
    expect(restCalls).toEqual(['POST /v3beta/analytics/metrics/compute']);
  });

  it('reads the spec from stdin', async () => {
    const result = await fullstory(
      ['analytics', 'metrics', 'compute', '--file', '-'],
      {},
      JSON.stringify(spec),
    );
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).rows[0].value).toBe(12);
  });

  it('reports a match in compare mode without changing the output', async () => {
    const result = await fullstory(
      ['analytics', 'metrics', 'compute', '--file', '-'],
      {
        FULLSTORY_BACKEND_COMPARE: '1',
      },
      JSON.stringify(spec),
    );
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('compare analytics.metrics.compute-spec: mcp and rest match.');
    expect(restCalls).toHaveLength(1);
  });

  it('exit 2 with both an ID and --file', async () => {
    const result = await fullstory(['analytics', 'metrics', 'compute', 'm1', '--file', 'x.json']);
    expect(result.status).toBe(2);
  });

  it('exit 4 for a spec file that is not JSON', async () => {
    const result = await fullstory(['analytics', 'metrics', 'compute', '--file', '-'], {}, 'nope');
    expect(result.status).toBe(4);
    expect(errorOf(result).code).toBe('invalid_spec');
  });
});

describe('with a login', () => {
  it('sends the org as a header and as org_id', async () => {
    const env = { FULLSTORY_API_KEY: '' };
    await fullstory(['login', '--no-browser', '--org', 'o-2-na1'], env);
    const result = await fullstory(['analytics', 'metrics', 'get', 'm1'], env);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).name).toBe('Checkout');
    expect(fake.mcpHeaders.at(-1)?.['mcp-param-orgid']).toBe('o-2-na1');
    expect(toolCalls.at(-1)).toEqual({ name: 'get_metric', args: { org_id: 'o-2-na1', id: 'm1' } });
  });
});
