import { describe, expect, it } from 'vitest';
import type { MetricComputation } from '../src/capabilities/metrics.ts';
import {
  renderComputation,
  renderMetric,
  renderMetricList,
  renderSegment,
  renderSegmentList,
} from '../src/render.ts';

describe('renderComputation', () => {
  it('names the segment on a total when the metric compares segments', () => {
    const text = renderComputation({
      result: {
        measures: [{ id: 'A', label: 'Views' }],
        rows: [],
        totals: [
          { measure: 'A', value: 120, segment: 'Mobile' },
          { measure: 'A', value: 80, segment: 'Desk\ntop' },
        ],
      },
      undefined_values: [],
    });
    expect(text).toContain('Total Views (Mobile): 120');
    expect(text).toContain('Total Views (Desk top): 80');
  });

  it('shows groups and compare values when there are any', () => {
    expect(
      renderComputation({
        result: {
          measures: [{ id: 'A', label: 'Views' }],
          rows: [
            { measure: 'A', groups: ['/home'], value: 1234.5, compare_value: 1000 },
            { measure: 'A', groups: ['/cart'], value: 3 },
          ],
          totals: [{ measure: 'A', value: 1237.5, compare_value: 1003 }],
        },
        undefined_values: [],
      }),
    ).toBe(
      [
        'Group  Value    Compared',
        '/home  1,234.5  1,000',
        '/cart  3',
        'Total Views: 1,237.5 (compared: 1,003)',
      ].join('\n'),
    );
  });

  it('puts a total label on one line, as table cells are', () => {
    expect(
      renderComputation({
        result: {
          measures: [{ id: 'A', label: 'Visits\nper\tday' }],
          rows: [{ measure: 'A', groups: [], value: 5 }],
          totals: [{ measure: 'A', value: 5, compare_value: 4 }],
        },
        undefined_values: [],
      }),
    ).toBe(['Value', '5', 'Total Visits per day: 5 (compared: 4)'].join('\n'));
  });

  it('shows the date, segment and measure columns when they differ by row', () => {
    expect(
      renderComputation({
        result: {
          measures: [{ id: 'A', label: 'Views' }, { id: 'B' }],
          rows: [
            { measure: 'A', from: '2026-12-01', groups: [], value: 1, segment: 'Mobile' },
            { measure: 'B', from: '2026-12-01', groups: [], value: 2, segment: 'Desktop' },
          ],
          totals: [],
        },
        undefined_values: [],
      }),
    ).toBe(
      [
        'Segment  Measure  From        Value',
        'Mobile   Views    2026-12-01  1',
        'Desktop  B        2026-12-01  2',
      ].join('\n'),
    );
  });

  it('names the values shown as 0 because they are undefined, on one line', () => {
    expect(
      renderComputation({
        result: {
          measures: [{ id: 'A' }],
          rows: [
            { measure: 'A', groups: ['/x'], value: 0 },
            { measure: 'A', groups: ['/y'], value: 0.5 },
          ],
          totals: [{ measure: 'A', value: 0 }],
        },
        undefined_values: ['A "/x"', 'A\ntotal'],
      }),
    ).toBe(
      [
        'Group  Value',
        '/x     0',
        '/y     0.5',
        'Total A: 0',
        'Undefined, shown as 0: A "/x", A total',
      ].join('\n'),
    );
  });

  it('names undefined values when there are no rows too', () => {
    expect(
      renderComputation({
        result: { measures: [{ id: 'A' }], rows: [], totals: [{ measure: 'A', value: 0 }] },
        undefined_values: ['A total'],
      }),
    ).toBe('No rows.\nTotal A: 0\nUndefined, shown as 0: A total');
  });

  it('says there are no rows instead of a lone header', () => {
    expect(
      renderComputation({
        result: { measures: [{ id: 'A' }], rows: [], totals: [] },
        undefined_values: [],
      }),
    ).toBe('No rows.');
  });

  it('shows the totals with their compare value when there are no rows', () => {
    expect(
      renderComputation({
        result: {
          measures: [{ id: 'A' }],
          rows: [],
          totals: [{ measure: 'A', value: 0, compare_value: 2 }],
        },
        undefined_values: [],
      }),
    ).toBe('No rows.\nTotal A: 0 (compared: 2)');
  });
});

function trend(froms: string[]): MetricComputation {
  return {
    result: {
      measures: [{ id: 'm1' }],
      rows: froms.map((from, index) => ({ measure: 'm1', from, groups: [], value: index })),
      totals: [],
    },
    undefined_values: [],
  };
}

describe('renderComputation periods', () => {
  it('shows a timestamp as date and minute', () => {
    const text = renderComputation(trend(['2026-12-05T13:00:00Z', '2026-12-05T14:00:00Z']));
    expect(text.split('\n')).toEqual([
      'From              Value',
      '2026-12-05 13:00  0',
      '2026-12-05 14:00  1',
    ]);
    expect(text).not.toContain('share a date');
  });

  it.each([
    ['segments', (name: string) => ({ measure: 'm1', groups: [], segment: name })],
    ['measures', (name: string) => ({ measure: name, groups: [] })],
    ['groups', (name: string) => ({ measure: 'm1', groups: [name] })],
  ])('adds no note when two %s share each date', (_kind, series) => {
    const text = renderComputation({
      result: {
        measures: [{ id: 'm1' }, { id: 'A' }, { id: 'B' }],
        rows: ['A', 'B'].flatMap(name =>
          ['2026-12-05', '2026-12-06'].map(from => ({ ...series(name), from, value: 1 })),
        ),
        totals: [],
      },
      undefined_values: [],
    });
    expect(text).not.toContain('share a date');
  });

  it('marks a partial hour after its time', () => {
    const computation = trend(['2026-12-05T13:00:00Z']);
    computation.result.rows = computation.result.rows.map(row => ({ ...row, partial: true }));
    expect(renderComputation(computation).split('\n')).toEqual([
      'From                        Value',
      '2026-12-05 13:00 (partial)  0',
    ]);
  });

  it('says so when hourly rows only carry the date', () => {
    const text = renderComputation(trend(['2026-12-05', '2026-12-05']));
    expect(text).toContain('Some rows share a date');
  });

  it('adds no note for daily rows', () => {
    expect(renderComputation(trend(['2026-12-05', '2026-12-06']))).not.toContain('share a date');
  });
});

describe('renderComputation numbers', () => {
  it('keeps 4 significant digits for values under 1, so a small value never reads as 0', () => {
    expect(
      renderComputation({
        result: {
          measures: [{ id: 'A' }],
          rows: [
            { measure: 'A', groups: ['/a'], value: 0.00001, compare_value: 0.000012345 },
            { measure: 'A', groups: ['/b'], value: 0.123456, compare_value: -0.00002 },
            { measure: 'A', groups: ['/c'], value: 0, compare_value: 1234.56789 },
            { measure: 'A', groups: ['/d'], value: -0.5, compare_value: -1234.56789 },
          ],
          totals: [{ measure: 'A', value: 0.0000456789, compare_value: 0.0000123 }],
        },
        undefined_values: [],
      }),
    ).toBe(
      [
        'Group  Value    Compared',
        '/a     0.00001  0.00001235',
        '/b     0.1235   -0.00002',
        '/c     0        1,234.5679',
        '/d     -0.5     -1,234.5679',
        'Total A: 0.00004568 (compared: 0.0000123)',
      ].join('\n'),
    );
  });

  it('marks a partial bucket after its date', () => {
    expect(
      renderComputation({
        result: {
          measures: [{ id: 'A' }],
          rows: [
            { measure: 'A', from: '2026-01-01', groups: [], value: 5, partial: false },
            { measure: 'A', from: '2026-01-02', groups: [], value: 2, partial: true },
          ],
          totals: [],
        },
        undefined_values: [],
      }),
    ).toBe(
      ['From                  Value', '2026-01-01            5', '2026-01-02 (partial)  2'].join(
        '\n',
      ),
    );
  });

  it('marks a partial bucket that has no date', () => {
    expect(
      renderComputation({
        result: {
          measures: [{ id: 'A' }],
          rows: [{ measure: 'A', groups: [], value: 2, partial: true }],
          totals: [],
        },
        undefined_values: [],
      }),
    ).toBe(['From       Value', '(partial)  2'].join('\n'));
  });
});

describe('renderMetric', () => {
  it('shows the spec, what it leaves out and the link', () => {
    expect(
      renderMetric({
        metric_id: 'm1',
        name: 'Checkout',
        description: 'Sessions that checked out',
        spec: { view: { type: 'number' } },
        valid: false,
        issues: [{ code: 'unsupported', message: "This org can't show the spec yet." }],
        metric_url: 'https://app.example/m1',
      }),
    ).toBe(
      [
        'Checkout  m1',
        'Sessions that checked out',
        'Spec:',
        '  {',
        '    "view": {',
        '      "type": "number"',
        '    }',
        '  }',
        'The spec leaves out:',
        "  This org can't show the spec yet.",
        'Open in Fullstory: https://app.example/m1',
      ].join('\n'),
    );
  });

  it('names the path of each issue, once, and keeps the name on one line', () => {
    expect(
      renderMetric({
        metric_id: 'm1',
        name: 'Multi\nline\tname',
        issues: [
          { code: 'unsupported', path: 'measures[0]', message: 'funnel step' },
          { path: 'view.type', message: 'view.type: unknown view' },
          { code: 'unsupported' },
          { path: 'show' },
        ],
      }),
    ).toBe(
      [
        'Multi line name  m1',
        'The spec leaves out:',
        '  measures[0]: funnel step',
        '  view.type: unknown view',
        '  unsupported',
        '  show: invalid',
      ].join('\n'),
    );
  });

  it('shows an issue that repeats once', () => {
    const text = renderMetric({
      metric_id: 'm1',
      spec: {},
      issues: [
        { path: 'metric.trend.b', message: 'not expressible' },
        { path: 'metric.trend.b', message: 'not expressible' },
      ],
    });
    expect(text.split('\n').filter(line => line.includes('metric.trend.b'))).toEqual([
      '  metric.trend.b: not expressible',
    ]);
  });

  it('keeps the link line on one line', () => {
    expect(
      renderMetric({ metric_id: 'm1', name: 'M', metric_url: 'https://app.example/m1\nx' }),
    ).toBe(['M  m1', 'Open in Fullstory: https://app.example/m1 x'].join('\n'));
    expect(
      renderSegment({ segment_id: 's1', name: 'S', segment_url: 'https://app.example/s1\nx' }),
    ).toBe(['S  s1', 'Open in Fullstory: https://app.example/s1 x'].join('\n'));
  });

  it('says the spec is missing on its own line, with no lead, when none is shown', () => {
    expect(
      renderMetric({
        metric_id: 'm1',
        name: 'Checkout',
        valid: false,
        issues: [{ code: 'unsupported', message: "This org can't show the spec yet." }],
      }),
    ).toBe(['Checkout  m1', "This org can't show the spec yet."].join('\n'));
  });

  it('keeps the lead for other issues, more than one, or one that names a field', () => {
    const missing = { code: 'unsupported', message: "This org can't show the spec yet." };
    expect(renderMetric({ metric_id: 'm1', issues: [{ message: 'other' }] })).toBe(
      ['(unnamed)  m1', 'The spec leaves out:', '  other'].join('\n'),
    );
    expect(renderMetric({ metric_id: 'm1', issues: [missing, { message: 'other' }] })).toBe(
      ['(unnamed)  m1', 'The spec leaves out:', `  ${missing.message}`, '  other'].join('\n'),
    );
    expect(
      renderMetric({
        metric_id: 'm1',
        issues: [{ code: 'unsupported', path: 'show', message: 'x' }],
      }),
    ).toBe(['(unnamed)  m1', 'The spec leaves out:', '  show: x'].join('\n'));
  });

  it('names an unnamed metric', () => {
    expect(renderMetric({ metric_id: 'm1' })).toBe('(unnamed)  m1');
  });
});

describe('renderSegment', () => {
  it('shows the filter and what it leaves out', () => {
    expect(
      renderSegment({
        segment_id: 's1',
        name: 'Buyers',
        filter: { did: [] },
        issues: [{ message: 'custom code' }],
        segment_url: 'https://app.example/s1',
      }),
    ).toBe(
      [
        'Buyers  s1',
        'Filter:',
        '  {',
        '    "did": []',
        '  }',
        'The filter leaves out:',
        '  custom code',
        'Open in Fullstory: https://app.example/s1',
      ].join('\n'),
    );
  });
});

describe('renderSegment headings and issues', () => {
  it('keeps the lead when the filter is shown', () => {
    expect(
      renderSegment({
        segment_id: 's1',
        filter: { did: [] },
        issues: [{ code: 'unsupported', message: 'custom code' }],
      }),
    ).toBe(
      [
        '(unnamed)  s1',
        'Filter:',
        '  {',
        '    "did": []',
        '  }',
        'The filter leaves out:',
        '  custom code',
      ].join('\n'),
    );
  });

  it('says the filter is missing on its own line, with no lead, when none is shown', () => {
    expect(
      renderSegment({
        segment_id: 's1',
        name: 'Buyers',
        valid: false,
        issues: [{ code: 'unsupported', message: "This org can't show the filter yet." }],
      }),
    ).toBe(['Buyers  s1', "This org can't show the filter yet."].join('\n'));
  });

  it('names the path of each issue and keeps the name on one line', () => {
    expect(
      renderSegment({
        segment_id: 's1',
        name: 'Two\r\nlines',
        issues: [{ path: 'did[1]', message: 'custom code' }],
      }),
    ).toBe(['Two  lines  s1', 'The filter leaves out:', '  did[1]: custom code'].join('\n'));
  });
});

describe('list renderers', () => {
  it('shows one metric per line with how many matched', () => {
    expect(
      renderMetricList({
        metrics: [
          {
            metric_id: 'm1',
            name: 'Checkout',
            updated_at: '2026-12-09T21:04:46Z',
            updated_by: 'jeff@example.com',
            measures: [],
            segments: [],
          },
          { metric_id: 'm22', measures: [], segments: [] },
        ],
        total: 9,
      }),
    ).toBe(
      [
        'ID   Name      Updated     By',
        'm1   Checkout  2026-12-09  jeff@example.com',
        'm22',
        '2 of 9',
      ].join('\n'),
    );
  });

  it('shows one segment per line with how many matched', () => {
    expect(
      renderSegmentList({
        segments: [{ segment_id: 's1', name: 'Buyers', updated_at: '2026-12-01T00:00:00Z' }],
        total: 1,
      }),
    ).toBe(['ID  Name    Updated     By', 's1  Buyers  2026-12-01', '1 of 1'].join('\n'));
  });

  it('says there are none instead of a lone header', () => {
    expect(renderMetricList({ metrics: [], total: 0 })).toBe('No metrics.');
    expect(renderSegmentList({ segments: [], total: 0 })).toBe('No segments.');
  });
});

describe('generated summaries in text', () => {
  it('shows only the text a person wrote, never the summary Fullstory wrote', () => {
    expect(
      renderMetric({ metric_id: 'm1', name: 'M', description: 'Owner note', summary: 'Counts' }),
    ).toBe(['M  m1', 'Owner note'].join('\n'));
    expect(renderSegment({ segment_id: 's1', name: 'S', summary: 'Did Purchase' })).toBe('S  s1');
  });
});
