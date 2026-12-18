import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type FakeFullstory,
  FakeRawResponse,
  type McpRequest,
  startFakeFullstory,
} from '../../core/test/support/fake-fullstory.ts';
import { errorOf, runCli } from './support/run.ts';

let configDir: string;
let fake: FakeFullstory;
const toolCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
const restCalls: string[] = [];
/** Per test answers by tool: structured output, or the text of a tool error. */
let answers: Record<string, unknown | { error: string }> = {};
let restAnswer: { status: number; body?: unknown } | FakeRawResponse | undefined;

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
  const answer = answers[name];
  if (answer && typeof answer === 'object' && 'error' in answer) {
    return {
      content: [{ type: 'text', text: (answer as { error: string }).error }],
      isError: true,
    };
  }
  const structured =
    name in answers
      ? answer
      : name === 'compute_metric'
        ? { metric_id: args.metric_id, metric_url: 'https://app.example/m', single: { value: 12 } }
        : name === 'v2_compute_metric'
          ? { valid: true, result: v3Result, query_url: 'https://app.example/q' }
          : name === 'get_metric'
            ? { metrics: [{ metric_id: 'm1', name: 'Checkout' }], total_matched: 1 }
            : name === 'v2_build_metric'
              ? { valid: true, metric_id: 'm9', metric_url: 'https://app.example/m9' }
              : undefined;
  if (structured === undefined) {
    // A v2 tool the org can't use.
    return {
      content: [{ type: 'text', text: `Tool "${name}" is not available for org o-1-na1.` }],
      isError: true,
    };
  }
  return {
    content: [{ type: 'text', text: JSON.stringify(structured) }],
    structuredContent: structured,
  };
}

beforeEach(async () => {
  configDir = mkdtempSync(join(tmpdir(), 'fullstory-cli-analytics-'));
  toolCalls.length = 0;
  restCalls.length = 0;
  answers = {};
  restAnswer = undefined;
  fake = await startFakeFullstory({
    orgs: ['o-1-na1', 'o-2-na1'],
    mcp: tool,
    route: request => {
      restCalls.push(`${request.method} ${request.path}`);
      if (request.path === '/v3beta/analytics/metrics/compute') {
        return restAnswer ?? { status: 200, body: { result: v3Result, undefined_values: [] } };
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
      result: {
        measures: [{ id: 'A' }],
        rows: [{ measure: 'A', groups: [], value: 12 }],
        totals: [],
      },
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

  it('keeps a 64-bit number in a REST answer exact', async () => {
    restAnswer = new FakeRawResponse(response => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(
        '{"result":{"measures":[{"id":"A"}],"rows":[{"measure":"A","groups":[1234567890123456789],"value":1}],"totals":[]},"undefined_values":[]}',
      );
    });
    const file = join(configDir, 'spec.json');
    writeFileSync(file, JSON.stringify(spec));
    const result = await fullstory(['analytics', 'metrics', 'compute', '--file', file], {
      FULLSTORY_BACKEND: 'rest',
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).result.rows[0].groups).toEqual(['1234567890123456789']);
  });

  it('reads the spec from stdin', async () => {
    const result = await fullstory(
      ['analytics', 'metrics', 'compute', '--file', '-'],
      {},
      JSON.stringify(spec),
    );
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).result.rows[0].value).toBe(12);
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
    expect(errorOf(result)).toEqual({
      code: 'usage',
      message: 'Pass a saved metric ID or --file, not both.',
      hint: 'See the examples in fullstory analytics metrics compute --help.',
    });
  });

  it.each([[[]], [['   ']]])('exit 2 with neither an ID nor --file: %j', async extra => {
    const result = await fullstory(['analytics', 'metrics', 'compute', ...extra]);
    expect(result.status).toBe(2);
    expect(errorOf(result).message).toBe('Pass a saved metric ID or --file.');
    expect(toolCalls).toEqual([]);
  });

  it('trims the saved metric ID', async () => {
    const result = await fullstory(['analytics', 'metrics', 'compute', ' m1 ']);
    expect(result.status).toBe(0);
    expect(toolCalls).toEqual([{ name: 'compute_metric', args: { metric_id: 'm1' } }]);
  });

  it.each([[['--time-range', 'today']], [['--from', '2026-01-01', '--to', '2026-01-02']]])(
    'exit 2 for --file with a time range: %j',
    async flags => {
      const file = join(configDir, 'spec.json');
      writeFileSync(file, JSON.stringify(spec));
      const result = await fullstory(['analytics', 'metrics', 'compute', '--file', file, ...flags]);
      expect(result.status).toBe(2);
      expect(errorOf(result).message).toContain('cannot also be provided when using --file');
      expect(toolCalls).toEqual([]);
    },
  );

  it('exit 2 for --time-range with --from', async () => {
    const result = await fullstory([
      'analytics',
      'metrics',
      'compute',
      'm1',
      '--time-range',
      'today',
      '--from',
      '2026-01-01',
      '--to',
      '2026-01-02',
    ]);
    expect(result.status).toBe(2);
    expect(errorOf(result).message).toContain('cannot also be provided when using --time-range');
    expect(toolCalls).toEqual([]);
  });

  it('sends a custom range for a saved metric', async () => {
    const result = await fullstory([
      'analytics',
      'metrics',
      'compute',
      'm1',
      '--from',
      '2026-01-01',
      '--to',
      '2026-01-31',
    ]);
    expect(result.status).toBe(0);
    expect(toolCalls).toEqual([
      {
        name: 'compute_metric',
        args: { metric_id: 'm1', start_date: '2026-01-01', end_date: '2026-01-31' },
      },
    ]);
  });

  it('exit 2 for a date that is not on the calendar, before any call', async () => {
    const result = await fullstory([
      'analytics',
      'metrics',
      'compute',
      'm1',
      '--from',
      '2026-02-31',
      '--to',
      '2026-03-01',
    ]);
    expect(result.status).toBe(2);
    expect(errorOf(result).message).toBe('"2026-02-31" is not a day on the calendar.');
    expect(toolCalls).toEqual([]);
  });

  it('exit 4 for a spec file that is not JSON', async () => {
    const result = await fullstory(['analytics', 'metrics', 'compute', '--file', '-'], {}, 'nope');
    expect(result.status).toBe(4);
    expect(errorOf(result)).toEqual({ code: 'invalid_spec', message: 'stdin is not valid JSON.' });
  });

  it('exit 4 for a spec file that holds a list', async () => {
    const file = join(configDir, 'list.json');
    writeFileSync(file, JSON.stringify([spec]));
    const result = await fullstory(['analytics', 'metrics', 'compute', '--file', file]);
    expect(result.status).toBe(4);
    expect(errorOf(result).message).toBe(`${JSON.stringify(file)} must contain a JSON object.`);
    expect(toolCalls).toEqual([]);
  });

  it('exit 2 for a spec file it cannot read', async () => {
    const file = join(configDir, 'missing.json');
    const result = await fullstory(['analytics', 'metrics', 'compute', '--file', file]);
    expect(result.status).toBe(2);
    expect(errorOf(result).message).toBe(
      `Can't read ${JSON.stringify(file)}: ENOENT: no such file or directory.`,
    );
    expect(toolCalls).toEqual([]);
  });

  it('exit 4 with a hint for a saved metric the org does not have', async () => {
    answers.compute_metric = { error: 'metric not found' };
    const result = await fullstory(['analytics', 'metrics', 'compute', 'zzz']);
    expect(result.status).toBe(4);
    expect(errorOf(result)).toEqual({
      code: 'invalid_spec',
      message: 'No metric "zzz" in this org.',
      hint: 'Find one with fullstory analytics metrics list --search <name>.',
    });
  });

  it.each([['mcp'], ['rest']])(
    'rejects fields the spec does not have the same way on %s, before any call',
    async backend => {
      const result = await fullstory(
        ['analytics', 'metrics', 'compute', '--file', '-'],
        { FULLSTORY_BACKEND: backend },
        JSON.stringify({ ...spec, comapre: {} }),
      );
      expect(result.status).toBe(4);
      expect(errorOf(result)).toEqual({
        code: 'invalid_spec',
        message: 'The spec has fields the CLI doesn\'t know: "comapre".',
        hint: 'Use only measures, time_range, view, segments, segment_scope, compare, show.',
      });
      expect(toolCalls).toEqual([]);
      expect(restCalls).toEqual([]);
    },
  );

  it('words a rejected spec the same on MCP and REST', async () => {
    answers.v2_compute_metric = {
      valid: false,
      issues: [{ code: 'invalid', path: 'view.type', message: 'unknown view', allowed: ['trend'] }],
    };
    restAnswer = {
      status: 400,
      body: {
        code: 'invalid_argument',
        message: 'Invalid argument provided',
        description: 'view.type: unknown view Allowed: trend.',
      },
    };
    const viaMcp = await fullstory(
      ['analytics', 'metrics', 'compute', '--file', '-'],
      {},
      JSON.stringify(spec),
    );
    const viaRest = await fullstory(
      ['analytics', 'metrics', 'compute', '--file', '-'],
      { FULLSTORY_BACKEND: 'rest' },
      JSON.stringify(spec),
    );
    expect(viaMcp.status).toBe(4);
    expect(viaRest.status).toBe(4);
    expect(viaRest.stderr).toBe(viaMcp.stderr);
    expect(errorOf(viaMcp)).toEqual({
      code: 'invalid_spec',
      message: 'Fullstory rejected the spec:\n  view.type: unknown view Allowed: trend.',
      hint: 'Fix every problem listed and run it again.',
    });
  });

  it('names fields of the flat spec and counts cut values the same on MCP and REST', async () => {
    answers.v2_compute_metric = {
      valid: false,
      issues: [
        {
          path: 'query.view.type',
          message: 'unknown view type',
          allowed: ['number', 'trend', 'breakdown'],
          allowed_omitted: 4,
        },
        { path: 'definition.measures[0].count.of', message: 'is required' },
      ],
    };
    restAnswer = {
      status: 400,
      body: {
        code: 'invalid_argument',
        message: 'Invalid argument provided',
        description:
          'view.type: unknown view type Allowed: number, trend, breakdown, and 4 more.\nmeasures[0].count.of: is required',
      },
    };
    const viaMcp = await fullstory(
      ['analytics', 'metrics', 'compute', '--file', '-'],
      {},
      JSON.stringify(spec),
    );
    const viaRest = await fullstory(
      ['analytics', 'metrics', 'compute', '--file', '-'],
      { FULLSTORY_BACKEND: 'rest' },
      JSON.stringify(spec),
    );
    expect(viaMcp.status).toBe(4);
    expect(viaRest.status).toBe(viaMcp.status);
    expect(viaRest.stderr).toBe(viaMcp.stderr);
    expect(errorOf(viaMcp).message).toBe(
      [
        'Fullstory rejected the spec:',
        '  view.type: unknown view type Allowed: number, trend, breakdown, and 4 more.',
        '  measures[0].count.of: is required',
      ].join('\n'),
    );
  });

  it('drops a path the message already starts with, the same on MCP and REST', async () => {
    answers.v2_compute_metric = {
      valid: false,
      issues: [
        {
          path: 'query.segment_scope',
          message: 'segment_scope "visit" is not known',
          allowed: ['session', 'user'],
        },
        {
          path: 'definition.measures[0].count.of.event',
          message: 'unknown event clik',
          allowed: ['click', 'dead_click'],
          allowed_omitted: 6,
          suggestions: ['click'],
        },
        { path: 'definition.measures', message: 'at least one count measure is required' },
      ],
    };
    restAnswer = {
      status: 400,
      body: {
        code: 'invalid_argument',
        message: 'Invalid argument provided',
        description: [
          'segment_scope: segment_scope "visit" is not known Allowed: session, user.',
          'measures[0].count.of.event: unknown event clik Allowed: click, dead_click, and 6 more. Did you mean: click?',
          'measures: at least one count measure is required',
        ].join('\n'),
      },
    };
    const viaMcp = await fullstory(
      ['analytics', 'metrics', 'compute', '--file', '-'],
      {},
      JSON.stringify(spec),
    );
    const viaRest = await fullstory(
      ['analytics', 'metrics', 'compute', '--file', '-'],
      { FULLSTORY_BACKEND: 'rest' },
      JSON.stringify(spec),
    );
    expect(viaMcp.status).toBe(4);
    expect(viaRest.status).toBe(viaMcp.status);
    expect(viaRest.stderr).toBe(viaMcp.stderr);
    expect(errorOf(viaMcp).message).toBe(
      [
        'Fullstory rejected the spec:',
        '  segment_scope "visit" is not known Allowed: session, user.',
        '  measures[0].count.of.event: unknown event clik Allowed: click, dead_click, and 6 more. Did you mean: click?',
        '  measures: at least one count measure is required',
      ].join('\n'),
    );
  });

  it.each([['mcp'], ['rest']])(
    'names undefined values in text mode on %s, and keeps them in JSON',
    async backend => {
      answers.v2_compute_metric = {
        valid: true,
        result: v3Result,
        undefined_values: ['A "/x"'],
      };
      restAnswer = { status: 200, body: { result: v3Result, undefined_values: ['A "/x"'] } };
      const env = { FULLSTORY_BACKEND: backend };
      const text = await fullstory(
        ['analytics', 'metrics', 'compute', '--file', '-'],
        { ...env, FULLSTORY_OUTPUT: 'text' },
        JSON.stringify(spec),
      );
      expect(text.status).toBe(0);
      expect(text.stdout).toBe('Value\n12\nUndefined, shown as 0: A "/x"\n');
      const json = await fullstory(
        ['analytics', 'metrics', 'compute', '--file', '-'],
        env,
        JSON.stringify(spec),
      );
      expect(JSON.parse(json.stdout).undefined_values).toEqual(['A "/x"']);
    },
  );

  it('shows groups and compare values in text mode', async () => {
    answers.compute_metric = {
      table: {
        total: 10,
        rows: [
          { group: '/home', value: 7 },
          { group: '/cart', value: 3 },
        ],
        comparison: { total: 8, rows: [{ group: '/home', value: 5 }] },
      },
    };
    const result = await fullstory(['analytics', 'metrics', 'compute', 'tbl'], {
      FULLSTORY_OUTPUT: 'text',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      [
        'Group  Value  Compared',
        '/home  7      5',
        '/cart  3',
        'Total A: 10 (compared: 8)',
        '',
      ].join('\n'),
    );
  });
});

describe('analytics metrics compute text for a trend spec', () => {
  const trend = {
    measures: [{ id: 'A', label: 'Rate' }],
    rows: [
      {
        measure: 'A',
        from: '2026-01-01',
        to: '2026-01-02',
        groups: [],
        value: 0.00001,
        partial: false,
      },
      {
        measure: 'A',
        from: '2026-01-02',
        to: '2026-01-03',
        groups: [],
        value: 0.123456,
        partial: true,
      },
    ],
    totals: [{ measure: 'A', value: 0.0000456789 }],
  };
  const expected = [
    'From                  Value',
    '2026-01-01            0.00001',
    '2026-01-02 (partial)  0.1235',
    'Total Rate: 0.00004568',
    '',
  ].join('\n');

  it.each([['mcp'], ['rest']])(
    'marks the partial bucket and keeps small values on %s',
    async backend => {
      answers.v2_compute_metric = { valid: true, result: trend, undefined_values: [] };
      restAnswer = { status: 200, body: { result: trend, undefined_values: [] } };
      const file = join(configDir, 'spec.json');
      writeFileSync(file, JSON.stringify(spec));
      const text = await fullstory(['analytics', 'metrics', 'compute', '--file', file], {
        FULLSTORY_OUTPUT: 'text',
        FULLSTORY_BACKEND: backend,
      });
      expect(text.status).toBe(0);
      expect(text.stdout).toBe(expected);
      const json = await fullstory(['analytics', 'metrics', 'compute', '--file', file], {
        FULLSTORY_BACKEND: backend,
      });
      expect(
        JSON.parse(json.stdout).result.rows.map((row: { value: number; partial: boolean }) => [
          row.value,
          row.partial,
        ]),
      ).toEqual([
        [0.00001, false],
        [0.123456, true],
      ]);
    },
  );
});

describe('analytics metrics get', () => {
  it('exit 4 with a hint for a metric the org does not have', async () => {
    answers.v2_get_metric = { error: 'metric zzz: NotFound' };
    const result = await fullstory(['analytics', 'metrics', 'get', 'zzz']);
    expect(result.status).toBe(4);
    expect(errorOf(result)).toEqual({
      code: 'invalid_spec',
      message: 'No metric "zzz" in this org.',
      hint: 'Find one with fullstory analytics metrics list --search <name>.',
    });
  });

  it('exit 3 for a metric you cannot see', async () => {
    answers.v2_get_metric = { error: 'metric zzz: PermissionDenied' };
    const result = await fullstory(['analytics', 'metrics', 'get', 'zzz']);
    expect(result.status).toBe(3);
    expect(errorOf(result).message).toBe('You don\'t have access to metric "zzz".');
  });

  it('names fields of the flat spec in what get leaves out, in JSON and text', async () => {
    answers.v2_get_metric = {
      valid: false,
      metric_id: 'm1',
      name: 'Visits',
      query: { view: { type: 'trend' } },
      issues: [
        { code: 'not_representable', path: 'query.view.every', message: 'no v0 equivalent' },
      ],
    };
    const json = await fullstory(['analytics', 'metrics', 'get', 'm1']);
    expect(JSON.parse(json.stdout).issues).toEqual([
      { code: 'not_representable', path: 'view.every', message: 'no v0 equivalent' },
    ]);
    const text = await fullstory(['analytics', 'metrics', 'get', 'm1'], {
      FULLSTORY_OUTPUT: 'text',
    });
    expect(text.stdout).toContain('The spec leaves out:\n  view.every: no v0 equivalent\n');
  });

  it('keeps the generated summary out of description on the fallback', async () => {
    answers.get_metric = {
      metrics: [{ metric_id: 'm1', description: 'Owner note', metric_description: 'Counts' }],
    };
    const result = await fullstory(['analytics', 'metrics', 'get', 'm1']);
    expect(JSON.parse(result.stdout)).toMatchObject({
      metric_id: 'm1',
      description: 'Owner note',
      summary: 'Counts',
    });
  });

  it('exit 2 for a blank ID, before any call', async () => {
    const result = await fullstory(['analytics', 'metrics', 'get', '  ']);
    expect(result.status).toBe(2);
    expect(errorOf(result).message).toBe('Pass a saved metric ID.');
    expect(toolCalls).toEqual([]);
  });
});

describe('analytics metrics list', () => {
  it('lists every metric by default', async () => {
    const result = await fullstory(['analytics', 'metrics', 'list']);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      metrics: [{ metric_id: 'm1', name: 'Checkout', measures: [], segments: [] }],
      total: 1,
    });
    expect(toolCalls).toEqual([{ name: 'get_metric', args: { regex: '.*', limit: 10 } }]);
  });

  it.each([[['--search', '  ']], [['--search', '']]])(
    'treats a blank search as none: %j',
    async flags => {
      const result = await fullstory(['analytics', 'metrics', 'list', ...flags]);
      expect(result.status).toBe(0);
      expect(toolCalls).toEqual([{ name: 'get_metric', args: { regex: '.*', limit: 10 } }]);
    },
  );

  it('sends --mine without a regex, and a trimmed search', async () => {
    await fullstory(['analytics', 'metrics', 'list', '--mine']);
    await fullstory(['analytics', 'metrics', 'list', '--search', ' check ', '--offset', '5']);
    expect(toolCalls).toEqual([
      { name: 'get_metric', args: { owned: true, limit: 10 } },
      { name: 'get_metric', args: { regex: 'check', limit: 10, offset: 5 } },
    ]);
  });

  it.each([['metrics'], ['segments']])(
    'exit 2 for %s list --limit above 25, before any call',
    async kind => {
      const result = await fullstory(['analytics', kind, 'list', '--limit', '26']);
      expect(result.status).toBe(2);
      expect(toolCalls).toEqual([]);
    },
  );

  it.each([
    ['metrics', 'get_metric'],
    ['segments', 'get_segment'],
  ])('exit 2 with a hint when %s list gets a pattern the server rejects', async (kind, name) => {
    answers[name] = { error: 'rpc error: code = InvalidArgument desc = invalid regex "("' };
    const result = await fullstory(['analytics', kind, 'list', '--search', '(']);
    expect(result.status).toBe(2);
    expect(errorOf(result)).toEqual({
      code: 'usage',
      message: '--search "(" isn\'t a valid regular expression.',
      hint: 'Escape special characters with a backslash.',
    });
  });

  it('shows a table in text mode', async () => {
    const result = await fullstory(['analytics', 'metrics', 'list'], { FULLSTORY_OUTPUT: 'text' });
    expect(result.stdout).toBe(
      ['ID  Name      Updated  By', 'm1  Checkout', '1 of 1', ''].join('\n'),
    );
  });

  it('says there are none in text mode, and keeps the JSON as it is', async () => {
    answers.get_metric = { metrics: [], total_matched: 0 };
    const text = await fullstory(['analytics', 'metrics', 'list', '--search', 'zzz'], {
      FULLSTORY_OUTPUT: 'text',
    });
    const json = await fullstory(['analytics', 'metrics', 'list', '--search', 'zzz']);
    expect(text.stdout).toBe('No metrics.\n');
    expect(JSON.parse(json.stdout)).toEqual({ metrics: [], total: 0 });
  });
});

describe('analytics segments', () => {
  it('lists every segment by default, and yours with --mine', async () => {
    answers.get_segment = {
      segments: [{ segment_id: 's1', name: 'Buyers', segment_description: 'bought ' }],
      total_matched: 1,
    };
    const all = await fullstory(['analytics', 'segments', 'list']);
    await fullstory(['analytics', 'segments', 'list', '--mine', '--limit', '3']);
    expect(all.status).toBe(0);
    expect(JSON.parse(all.stdout)).toEqual({
      segments: [{ segment_id: 's1', name: 'Buyers', summary: 'bought' }],
      total: 1,
    });
    expect(toolCalls).toEqual([
      { name: 'get_segment', args: { regex: '.*', limit: 10 } },
      { name: 'get_segment', args: { owned: true, limit: 3 } },
    ]);
  });

  it('keeps the owner text and the generated summary apart, in JSON and text', async () => {
    answers.get_segment = {
      segments: [
        { segment_id: 's1', description: 'Owned by sales', segment_description: 'Did Purchase' },
      ],
    };
    const list = await fullstory(['analytics', 'segments', 'list']);
    expect(JSON.parse(list.stdout).segments).toEqual([
      { segment_id: 's1', description: 'Owned by sales', summary: 'Did Purchase' },
    ]);
    answers.get_segment = { segments: [{ segment_id: 's2', segment_description: 'Did Purchase' }] };
    const json = await fullstory(['analytics', 'segments', 'get', 's2']);
    expect(JSON.parse(json.stdout)).toMatchObject({ segment_id: 's2', summary: 'Did Purchase' });
    expect(JSON.parse(json.stdout).description).toBeUndefined();
    const text = await fullstory(['analytics', 'segments', 'get', 's2'], {
      FULLSTORY_OUTPUT: 'text',
    });
    expect(text.stdout).toBe(
      ['(unnamed)  s2', "This org can't show the filter yet.", ''].join('\n'),
    );
  });

  it('names fields of the filter file in what segment get leaves out', async () => {
    answers.v2_get_segment = {
      valid: false,
      segment_id: 's1',
      filter: { did: [] },
      issues: [{ code: 'not_representable', path: 'definition.filter.user[0]', message: 'custom' }],
    };
    const json = await fullstory(['analytics', 'segments', 'get', 's1']);
    expect(JSON.parse(json.stdout).issues).toEqual([
      { code: 'not_representable', path: 'user[0]', message: 'custom' },
    ]);
  });

  it('exit 4 with a hint for a segment the v1 tool does not find', async () => {
    answers.get_segment = { error: 'segment "zzz" not found' };
    const result = await fullstory(['analytics', 'segments', 'get', 'zzz']);
    expect(result.status).toBe(4);
    expect(errorOf(result)).toEqual({
      code: 'invalid_spec',
      message: 'No segment "zzz" in this org.',
      hint: 'Find one with fullstory analytics segments list --search <name>.',
    });
    expect(toolCalls.map(call => call.name)).toEqual(['v2_get_segment', 'get_segment']);
  });

  it('builds a segment from who to match', async () => {
    answers.build_segment = {
      segment_id: 's2',
      segment_url: 'https://app.example/s2',
      segment_name: 'Buyers',
    };
    const result = await fullstory([
      'analytics',
      'segments',
      'create',
      ' people who bought ',
      '--name',
      '  ',
      '--description',
      ' d ',
    ]);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      segment_id: 's2',
      segment_url: 'https://app.example/s2',
      name: 'Buyers',
    });
    expect(toolCalls).toEqual([
      { name: 'build_segment', args: { query: 'people who bought', description: 'd' } },
    ]);
  });

  it('builds a segment over a custom range', async () => {
    answers.build_segment = { segment_id: 's2' };
    const result = await fullstory([
      'analytics',
      'segments',
      'create',
      'buyers',
      '--from',
      '2026-01-01',
      '--to',
      '2026-01-31',
    ]);
    expect(result.status).toBe(0);
    expect(toolCalls).toEqual([
      {
        name: 'build_segment',
        args: { query: 'buyers', start_date: '2026-01-01', end_date: '2026-01-31' },
      },
    ]);
  });

  it.each([[['--time-range', 'today']], [['--from', '2026-01-01', '--to', '2026-01-02']]])(
    'exit 2 for --file with a time range: %j',
    async flags => {
      const result = await fullstory(
        ['analytics', 'segments', 'create', '--file', '-', ...flags],
        {},
        '{}',
      );
      expect(result.status).toBe(2);
      expect(errorOf(result).message).toContain('cannot also be provided when using --file');
      expect(toolCalls).toEqual([]);
    },
  );

  it('keeps each saved line on one line in text mode', async () => {
    answers.v2_build_segment = {
      valid: true,
      segment_id: 's3\nx',
      segment_url: 'https://app.example/s3\nx',
    };
    answers.build_segment = { segment_id: 's2\nx', segment_url: 'https://app.example/s2\nx' };
    const text = { FULLSTORY_OUTPUT: 'text' };
    const fromFile = await fullstory(
      ['analytics', 'segments', 'create', '--file', '-'],
      text,
      '{}',
    );
    expect(fromFile.stdout).toBe(
      ['Saved segment s3 x', 'Open in Fullstory: https://app.example/s3 x', ''].join('\n'),
    );
    const built = await fullstory(['analytics', 'segments', 'create', 'buyers'], text);
    expect(built.stdout).toBe(
      ['Saved segment s2 x', 'Open in Fullstory: https://app.example/s2 x', ''].join('\n'),
    );
  });

  it('names the saved segment from --file with --name', async () => {
    answers.v2_build_segment = { valid: true, segment_id: 's3' };
    const result = await fullstory(
      ['analytics', 'segments', 'create', '--file', '-', '--name', 'Buyers'],
      { FULLSTORY_OUTPUT: 'text' },
      '{}',
    );
    expect(result.stdout).toBe('Saved segment Buyers s3\n');
  });

  it('saves a filter from stdin', async () => {
    answers.v2_build_segment = { valid: true, segment_id: 's3' };
    const filter = { did: [] };
    const result = await fullstory(
      ['analytics', 'segments', 'create', '--file', '-'],
      {},
      JSON.stringify(filter),
    );
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ segment_id: 's3' });
    expect(toolCalls).toEqual([{ name: 'v2_build_segment', args: { filter } }]);
  });

  it.each([
    [[], 'Describe who to match or pass --file.'],
    [['  '], 'Describe who to match or pass --file.'],
    [['--description', 'Users who never checked out'], 'Describe who to match or pass --file.'],
    [['who', '--file', 'x'], 'Describe who to match or pass --file, not both.'],
  ])('exit 2 for %j', async (extra, message) => {
    const result = await fullstory(['analytics', 'segments', 'create', ...extra]);
    expect(result.status).toBe(2);
    expect(errorOf(result)).toEqual({
      code: 'usage',
      message,
      hint: 'See the examples in fullstory analytics segments create --help.',
    });
    expect(toolCalls).toEqual([]);
  });
});

describe('analytics metrics create', () => {
  it('saves a spec file with the v2 tool', async () => {
    const file = join(configDir, 'spec.json');
    writeFileSync(file, JSON.stringify(spec));
    const result = await fullstory(['analytics', 'metrics', 'create', '--file', file]);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      metric_id: 'm9',
      metric_url: 'https://app.example/m9',
    });
    expect(toolCalls.map(call => call.name)).toEqual(['v2_build_metric']);
  });

  it('names the saved metric from --file with --name', async () => {
    answers.v2_build_metric = { valid: true, metric_id: 'm9' };
    const result = await fullstory(
      ['analytics', 'metrics', 'create', '--file', '-', '--name', 'Checkout'],
      { FULLSTORY_OUTPUT: 'text' },
      JSON.stringify(spec),
    );
    expect(result.stdout).toBe('Saved metric Checkout m9\n');
  });

  it('keeps each saved line on one line in text mode', async () => {
    answers.v2_build_metric = {
      valid: true,
      metric_id: 'm9\nx',
      metric_url: 'https://app.example/m9\nx',
    };
    answers.build_metric = { metric_id: 'm2\nx', metric_url: 'https://app.example/m2\nx' };
    const text = { FULLSTORY_OUTPUT: 'text' };
    const fromFile = await fullstory(
      ['analytics', 'metrics', 'create', '--file', '-'],
      text,
      JSON.stringify(spec),
    );
    expect(fromFile.stdout).toBe(
      ['Saved metric m9 x', 'Open in Fullstory: https://app.example/m9 x', ''].join('\n'),
    );
    const built = await fullstory(
      ['analytics', 'metrics', 'create', 'checkouts', '--type', 'trend'],
      text,
    );
    expect(built.stdout).toBe(
      ['Saved metric m2 x', 'Open in Fullstory: https://app.example/m2 x', ''].join('\n'),
    );
  });

  it('exit 2 for a question without --type', async () => {
    const result = await fullstory(['analytics', 'metrics', 'create', 'checkouts']);
    expect(result.status).toBe(2);
    expect(toolCalls).toEqual([]);
  });

  it.each([
    [[], 'Pass a question or --file.'],
    [['   ', '--type', 'trend'], 'Pass a question or --file.'],
    [['q', '--file', 'x'], 'Pass a question or --file, not both.'],
  ])('exit 2 for %j', async (extra, message) => {
    const result = await fullstory(['analytics', 'metrics', 'create', ...extra]);
    expect(result.status).toBe(2);
    expect(errorOf(result)).toEqual({
      code: 'usage',
      message,
      hint: 'See the examples in fullstory analytics metrics create --help.',
    });
    expect(toolCalls).toEqual([]);
  });

  it.each([[['--type', 'trend']], [['--segment', 's1']], [['--time-range', 'today']]])(
    'exit 2 for --file with a question flag: %j',
    async flags => {
      const file = join(configDir, 'spec.json');
      writeFileSync(file, JSON.stringify(spec));
      const result = await fullstory(['analytics', 'metrics', 'create', '--file', file, ...flags]);
      expect(result.status).toBe(2);
      expect(errorOf(result).message).toContain('cannot also be provided when using --file');
      expect(toolCalls).toEqual([]);
    },
  );

  it('rejects fields the spec does not have before saving', async () => {
    const result = await fullstory(
      ['analytics', 'metrics', 'create', '--file', '-'],
      {},
      JSON.stringify({ ...spec, colour: 'red' }),
    );
    expect(result.status).toBe(4);
    expect(toolCalls).toEqual([]);
  });

  it('trims the question, name and description, and leaves blank ones out', async () => {
    answers.build_metric = { metric_id: 'm2', metric_name: 'Checkouts' };
    const result = await fullstory([
      'analytics',
      'metrics',
      'create',
      ' checkouts ',
      '--type',
      'trend',
      '--name',
      '   ',
      '--description',
      ' d ',
      '--time-range',
      'yesterday',
    ]);
    expect(result.status).toBe(0);
    expect(toolCalls).toEqual([
      {
        name: 'build_metric',
        args: {
          query: 'checkouts',
          output_type: 'trend',
          metric_description: 'd',
          time_range: 'yesterday',
        },
      },
    ]);
  });

  it('saves a spec file with a trimmed name, and leaves a blank description out', async () => {
    const result = await fullstory(
      ['analytics', 'metrics', 'create', '--file', '-', '--name', ' Mine ', '--description', ' '],
      {},
      JSON.stringify(spec),
    );
    expect(result.status).toBe(0);
    expect(toolCalls).toEqual([
      expect.objectContaining({
        name: 'v2_build_metric',
        args: expect.objectContaining({ name: 'Mine' }),
      }),
    ]);
    expect(toolCalls[0]?.args).not.toHaveProperty('description');
  });
});

describe('without a login', () => {
  const noLogin = { FULLSTORY_API_KEY: '' };

  it('exit 3 once the checks pass', async () => {
    const result = await fullstory(['analytics', 'metrics', 'compute', 'm1'], noLogin);
    expect(result.status).toBe(3);
  });

  it.each([
    [['metrics', 'create', 'checkouts'], 2, 'A question needs --type.'],
    [
      ['metrics', 'create', 'q', '--type', 'trend', '--from', '2026-13-01', '--to', '2026-12-01'],
      2,
      '"2026-13-01" is not a day on the calendar.',
    ],
    [
      ['metrics', 'create', 'q', '--type', 'trend', '--from', '2026-02-01', '--to', '2026-01-01'],
      2,
      'The range starts on "2026-02-01", after it ends on "2026-01-01".',
    ],
    [
      ['metrics', 'compute', 'm1', '--from', '2026-02-31', '--to', '2026-03-01'],
      2,
      '"2026-02-31" is not a day on the calendar.',
    ],
    [
      ['segments', 'create', 'buyers', '--from', '2026-13-01', '--to', '2026-12-01'],
      2,
      '"2026-13-01" is not a day on the calendar.',
    ],
    [
      ['segments', 'create', 'buyers', '--from', '2026-02-01', '--to', '2026-01-01'],
      2,
      'The range starts on "2026-02-01", after it ends on "2026-01-01".',
    ],
    [['metrics', 'compute', '--file', '/nonexistent/spec.json'], 2, "Can't read"],
    [['metrics', 'create', '--file', '/nonexistent/spec.json'], 2, "Can't read"],
    [['segments', 'create', '--file', '/nonexistent/filter.json'], 2, "Can't read"],
  ])('checks %j before the login', async (args, status, message) => {
    const result = await fullstory(['analytics', ...args], noLogin);
    expect(result.status).toBe(status);
    expect(errorOf(result).message).toContain(message);
  });

  it.each([
    [['metrics', 'compute', '--file', '-'], 'nope', 'stdin is not valid JSON.'],
    [['metrics', 'create', '--file', '-'], 'nope', 'stdin is not valid JSON.'],
    [['segments', 'create', '--file', '-'], '[]', 'stdin must contain a JSON object.'],
    [
      ['metrics', 'compute', '--file', '-'],
      JSON.stringify({ ...spec, comapre: {} }),
      'The spec has fields the CLI doesn\'t know: "comapre".',
    ],
    [
      ['metrics', 'create', '--file', '-'],
      JSON.stringify({ ...spec, comapre: {} }),
      'The spec has fields the CLI doesn\'t know: "comapre".',
    ],
  ])('exit 4 for %j with a bad file, before the login', async (args, stdin, message) => {
    const result = await fullstory(['analytics', ...args], noLogin, stdin);
    expect(result.status).toBe(4);
    expect(errorOf(result).message).toBe(message);
  });
});

describe('a blank side of a custom range', () => {
  const commands = [
    ['metrics', 'compute', 'm1'],
    ['metrics', 'create', 'q', '--type', 'trend'],
  ];

  it.each(
    commands.flatMap(command => [
      [command, ['--from', '', '--to', '2026-01-05'], ['--to', '2026-01-05']],
      [command, ['--from', '  ', '--to', '2026-01-05'], ['--to', '2026-01-05']],
      [command, ['--from', '2026-01-01', '--to', ''], ['--from', '2026-01-01']],
      [command, ['--from', '2026-01-01', '--to', '  '], ['--from', '2026-01-01']],
    ]),
  )('%j with %j exits 2 like %j, before any call', async (command, blank, missing) => {
    const withMissing = await fullstory(['analytics', ...command, ...missing]);
    const withBlank = await fullstory(['analytics', ...command, ...blank]);
    expect(withMissing.status).toBe(2);
    expect(withBlank.status).toBe(2);
    expect(errorOf(withBlank)).toEqual(errorOf(withMissing));
    const text = { FULLSTORY_OUTPUT: 'text' };
    const textMissing = await fullstory(['analytics', ...command, ...missing], text);
    const textBlank = await fullstory(['analytics', ...command, ...blank], text);
    expect(textBlank.status).toBe(2);
    expect(textBlank.stderr).toBe(textMissing.stderr);
    expect(toolCalls).toEqual([]);
  });

  it.each(commands.map(command => [command]))(
    '%j with both sides blank sends no custom range',
    async command => {
      answers.build_metric = { metric_id: 'm2', metric_name: 'Checkouts' };
      const result = await fullstory(['analytics', ...command, '--from', ' ', '--to', '']);
      expect(result.status).toBe(0);
      expect(toolCalls).toHaveLength(1);
      expect(toolCalls[0]?.args).not.toHaveProperty('start_date');
      expect(toolCalls[0]?.args).not.toHaveProperty('end_date');
    },
  );
});

describe('with a login', () => {
  it('sends the org as a header and as org_id, and falls back to v1 tools', async () => {
    const env = { FULLSTORY_API_KEY: '' };
    await fullstory(['login', '--no-browser', '--org', 'o-2-na1'], env);
    const result = await fullstory(['analytics', 'metrics', 'get', 'm1'], env);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      metric_id: 'm1',
      name: 'Checkout',
      valid: false,
      issues: [{ code: 'unsupported', message: "This org can't show the spec yet." }],
    });
    expect(fake.mcpHeaders.at(-1)?.['mcp-param-orgid']).toBe('o-2-na1');
    expect(toolCalls).toEqual([
      { name: 'v2_get_metric', args: { org_id: 'o-2-na1', id: 'm1' } },
      { name: 'get_metric', args: { org_id: 'o-2-na1', id: 'm1' } },
    ]);
  });
});
