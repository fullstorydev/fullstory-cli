import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateShapesSource } from '../../src/banner/generate.ts';
import { inkGrid } from '../../src/banner/raster.ts';
import { shapes } from '../../src/banner/shapes.ts';
import { inkAt, nearestShape } from '../../src/banner/shapes-lookup.ts';

describe('shapes', () => {
  it('has 15 aspects from 0.30 to 0.65', () => {
    expect(shapes).toHaveLength(15);
    expect(shapes[0]?.aspect).toBe(0.3);
    expect(shapes[14]?.aspect).toBe(0.65);
  });

  it('picks the nearest aspect', () => {
    expect(nearestShape(0.333).aspect).toBe(0.325);
    expect(nearestShape(9).aspect).toBe(0.65);
    expect(nearestShape(0).aspect).toBe(0.3);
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

  it('is current with the generator', () => {
    const committed = readFileSync(join(import.meta.dirname, '../../src/banner/shapes.ts'), 'utf8');
    expect(generateShapesSource()).toBe(committed);
  });
});
