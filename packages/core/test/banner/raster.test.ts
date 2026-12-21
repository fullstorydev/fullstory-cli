import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contrast, inkGrid, parsePath } from '../../src/banner/raster.ts';

interface Golden {
  aspect: number;
  capPx: number;
  markCols: number;
  wordCols: number;
  rows: number[][];
}

const golden: Golden[] = JSON.parse(readFileSync(join(import.meta.dirname, 'golden.json'), 'utf8'));

describe('inkGrid', () => {
  for (const expected of golden) {
    it(`matches the reference grid at aspect ${expected.aspect}, cap ${expected.capPx} px`, () => {
      const grid = inkGrid(expected.aspect, expected.capPx);
      expect(grid.markCols).toBe(expected.markCols);
      expect(grid.wordCols).toBe(expected.wordCols);
      expect(grid.rows).toHaveLength(expected.rows.length);
      let maxDiff = 0;
      for (const [r, row] of expected.rows.entries()) {
        expect(grid.rows[r]).toHaveLength(row.length);
        for (const [c, value] of row.entries()) {
          maxDiff = Math.max(maxDiff, Math.abs((grid.rows[r]?.[c] ?? 0) - value));
        }
      }
      expect(maxDiff).toBeLessThanOrEqual(0.02);
    });
  }
});

describe('contrast', () => {
  it('maps the center to one half', () => {
    expect(contrast(0.54, 1.8, 0.54)).toBe(0.5);
  });
});

describe('parsePath', () => {
  it('parses a closed square into one polygon', () => {
    const polygons = parsePath('M0 0L10 0V10H0Z');
    expect(polygons).toHaveLength(1);
    expect(polygons[0]?.length).toBeGreaterThanOrEqual(4);
    expect(polygons[0]?.length).toBeLessThanOrEqual(5);
  });
});
