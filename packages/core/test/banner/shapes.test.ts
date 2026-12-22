import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateShapesSource } from '../../src/banner/generate.ts';
import { inkGrid } from '../../src/banner/raster.ts';
import { shapes, smallShapes } from '../../src/banner/shapes.ts';
import { inkAt, nearestShape } from '../../src/banner/shapes-lookup.ts';

describe('shapes', () => {
  it('has 15 aspects from 0.30 to 0.65 in each size', () => {
    for (const [set, capPx] of [
      [shapes, 12],
      [smallShapes, 8],
    ] as const) {
      expect(set).toHaveLength(15);
      expect(set[0]?.aspect).toBe(0.3);
      expect(set[14]?.aspect).toBe(0.65);
      expect(set.every(shape => shape.capPx === capPx)).toBe(true);
    }
  });

  it('picks the nearest aspect', () => {
    expect(nearestShape(0.333).aspect).toBe(0.325);
    expect(nearestShape(9).aspect).toBe(0.65);
    expect(nearestShape(0).aspect).toBe(0.3);
    expect(nearestShape(0.333, smallShapes)).toBe(smallShapes[1]);
  });

  it('decodes ink that matches the raster', () => {
    const shape = nearestShape(0.475);
    expect(shape.aspect).toBe(0.475);
    const grid = inkGrid(0.475);
    grid.rows.forEach((row, rowIndex) => {
      row.forEach((expected, colIndex) => {
        expect(Math.abs(inkAt(shape, rowIndex, colIndex) - expected)).toBeLessThanOrEqual(1 / 255);
      });
    });
  });

  it('decodes small ink that matches the raster', () => {
    const shape = nearestShape(0.475, smallShapes);
    const grid = inkGrid(0.475, 8);
    expect(grid.rows).toHaveLength(12);
    grid.rows.forEach((row, rowIndex) => {
      row.forEach((expected, colIndex) => {
        expect(Math.abs(inkAt(shape, rowIndex, colIndex) - expected)).toBeLessThanOrEqual(1 / 255);
      });
    });
    expect(inkAt(shape, 12, 0)).toBe(0);
  });

  it('is current with the generator', () => {
    const committed = readFileSync(join(import.meta.dirname, '../../src/banner/shapes.ts'), 'utf8');
    expect(generateShapesSource()).toBe(committed);
  });
});
