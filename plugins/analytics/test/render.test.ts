import { describe, expect, it } from 'vitest';
import type { MetricComputation } from '../src/capabilities/metrics.ts';
import { renderComputation, renderMetric, renderSegment } from '../src/render.ts';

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

describe('renderComputation', () => {
  it('shows a timestamp as date and minute', () => {
    const text = renderComputation(trend(['2026-12-05T13:00:00Z', '2026-12-05T14:00:00Z']));
    expect(text).toContain('2026-12-05 13:00');
    expect(text).toContain('2026-12-05 14:00');
    expect(text).not.toContain('share a date');
  });

  it('says so when hourly rows only carry the date', () => {
    const text = renderComputation(trend(['2026-12-05', '2026-12-05']));
    expect(text).toContain('Some rows share a date');
  });

  it('adds no note for daily rows', () => {
    expect(renderComputation(trend(['2026-12-05', '2026-12-06']))).not.toContain('share a date');
  });
});

describe('renderMetric', () => {
  it('shows each issue once, with its path', () => {
    const text = renderMetric({
      metric_id: 'm1',
      issues: [
        { path: 'metric.trend.a', message: 'not expressible' },
        { path: 'metric.trend.b', message: 'not expressible' },
        { path: 'metric.trend.b', message: 'not expressible' },
      ],
    });
    expect(text.split('\n')).toEqual([
      'm1',
      'The spec leaves out:',
      '  metric.trend.a: not expressible',
      '  metric.trend.b: not expressible',
    ]);
  });
});

describe('renderSegment', () => {
  it('skips the path when the message starts with it', () => {
    const text = renderSegment({
      segment_id: 's1',
      filter: {},
      issues: [{ path: 'constraints.time_range', message: 'constraints.time_range is reserved' }],
    });
    expect(text).toContain('\n  constraints.time_range is reserved');
  });

  it('shows the ID alone and says why there is no filter', () => {
    const text = renderSegment({ segment_id: 'everyone', valid: false });
    expect(text.split('\n')).toEqual([
      'everyone',
      "The filter format can't show this segment yet.",
    ]);
  });
});
