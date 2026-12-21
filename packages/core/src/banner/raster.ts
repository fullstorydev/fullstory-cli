import {
  MARK_HEIGHT,
  MARK_PATH,
  MARK_WIDTH,
  WORDMARK_BASELINE,
  WORDMARK_CAP_TOP,
  WORDMARK_LEFT,
  WORDMARK_PATH,
  WORDMARK_RIGHT,
} from './logo.ts';

export type Polygon = Array<[number, number]>;

const CURVE_STEPS = 16;
const SUPERSAMPLE = 6;
const CAP_PX = 12;
const GAP_COLUMNS = 2;
const CONTRAST_K = 1.8;
const CONTRAST_CENTER = 0.54;
const CONTRAST_GAMMA = 1;
// The mark's middle strip is two logo units wide; snapping keeps it that wide.
const MARK_STEM_UNITS = 2;

/** Flattens absolute M L H V C Z path data into polygons. */
export function parsePath(d: string): Polygon[] {
  const tokens = d.match(/[MLHVCZ]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? [];
  const polygons: Polygon[] = [];
  let current: Polygon = [];
  let x = 0;
  let y = 0;
  let index = 0;
  let command = '';
  const number = (): number => Number(tokens[index++]);

  while (index < tokens.length) {
    const token = tokens[index] as string;
    if (/^[MLHVCZ]$/.test(token)) {
      command = token;
      index++;
      if (command === 'Z') {
        if (current.length > 0) polygons.push(current);
        current = [];
        continue;
      }
    }
    if (command === 'M') {
      if (current.length > 0) polygons.push(current);
      x = number();
      y = number();
      current = [[x, y]];
      command = 'L';
    } else if (command === 'L') {
      x = number();
      y = number();
      current.push([x, y]);
    } else if (command === 'H') {
      x = number();
      current.push([x, y]);
    } else if (command === 'V') {
      y = number();
      current.push([x, y]);
    } else if (command === 'C') {
      const x1 = number();
      const y1 = number();
      const x2 = number();
      const y2 = number();
      const x3 = number();
      const y3 = number();
      const x0 = x;
      const y0 = y;
      for (let step = 1; step <= CURVE_STEPS; step++) {
        const t = step / CURVE_STEPS;
        const u = 1 - t;
        current.push([
          u ** 3 * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t ** 3 * x3,
          u ** 3 * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t ** 3 * y3,
        ]);
      }
      x = x3;
      y = y3;
    } else {
      // Unsupported command: skip the token so parsing always ends.
      index++;
    }
  }
  if (current.length > 0) polygons.push(current);
  return polygons;
}

interface Edge {
  ax: number;
  ay: number;
  bx: number;
  by: number;
}

/** Fraction of each cell covered by the shape, from supersampled scanlines. */
export function coverage(
  polys: Polygon[],
  evenOdd: boolean,
  x0: number,
  y0: number,
  sx: number,
  sy: number,
  cols: number,
  rows: number,
  ss = SUPERSAMPLE,
): number[][] {
  const edges: Edge[] = [];
  for (const poly of polys) {
    for (const [i, a] of poly.entries()) {
      const b = poly[(i + 1) % poly.length] as [number, number];
      if (a[1] !== b[1]) edges.push({ ax: a[0], ay: a[1], bx: b[0], by: b[1] });
    }
  }
  const inside = (winding: number): boolean =>
    evenOdd ? Math.abs(winding) % 2 === 1 : winding !== 0;

  const grid: number[][] = Array.from({ length: rows }, () => new Array<number>(cols).fill(0));
  const weight = 1 / ss / ss;
  for (let r = 0; r < rows; r++) {
    const row = grid[r] as number[];
    for (let s = 0; s < ss; s++) {
      const y = y0 + (r + (s + 0.5) / ss) * sy;
      const crossings: Array<[number, number]> = [];
      for (const { ax, ay, bx, by } of edges) {
        if (ay <= y !== by <= y) {
          crossings.push([ax + ((y - ay) * (bx - ax)) / (by - ay), by > ay ? 1 : -1]);
        }
      }
      crossings.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
      const spans: Array<[number, number]> = [];
      let winding = 0;
      let start = 0;
      for (const [x, direction] of crossings) {
        const before = inside(winding);
        winding += direction;
        const after = inside(winding);
        if (!before && after) start = x;
        if (before && !after) spans.push([start, x]);
      }
      for (const [a, b] of spans) {
        for (let c = 0; c < cols; c++) {
          const cellStart = x0 + c * sx;
          for (let t = 0; t < ss; t++) {
            const xx = cellStart + ((t + 0.5) / ss) * sx;
            if (a <= xx && xx < b) row[c] = (row[c] as number) + weight;
          }
        }
      }
    }
  }
  return grid;
}

function xRange(poly: Polygon): [number, number] {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const [x] of poly) {
    min = Math.min(min, x);
    max = Math.max(max, x);
  }
  return [min, max];
}

/** Groups subpaths into letters: outlines that overlap in x belong together (an o and its hole). */
export function letters(polys: Polygon[]): Polygon[][] {
  const sorted = [...polys].sort((p, q) => xRange(p)[0] - xRange(q)[0]);
  const groups: Array<{ polys: Polygon[]; x0: number; x1: number }> = [];
  for (const poly of sorted) {
    const [x0, x1] = xRange(poly);
    const group = groups.find(g => x0 < g.x1 && x1 > g.x0);
    if (group) {
      group.polys.push(poly);
      group.x0 = Math.min(group.x0, x0);
      group.x1 = Math.max(group.x1, x1);
    } else {
      groups.push({ polys: [poly], x0, x1 });
    }
  }
  return groups.map(g => g.polys);
}

/** Contrast curve: steepens around `center`, clamped to 0..1. */
export function contrast(v: number, k: number, center: number, gamma = 1): number {
  return Math.max(0, Math.min(1, (v - center) * k + 0.5)) ** gamma;
}

// How sharp a coverage grid is: the closer cells sit to fully in or out, the higher.
function crisp(grid: number[][]): number {
  let sum = 0;
  let count = 0;
  for (const row of grid) {
    for (const v of row) {
      if (v > 0.02) {
        sum += Math.abs(v - 0.5) * 2;
        count++;
      }
    }
  }
  return sum / Math.max(1, count);
}

// Tries small horizontal shifts per letter and keeps the sharpest one.
function hinted(
  parts: Polygon[][],
  evenOdd: boolean,
  x0: number,
  y0: number,
  sx: number,
  sy: number,
  cols: number,
  rows: number,
): number[][] {
  const total: number[][] = Array.from({ length: rows }, () => new Array<number>(cols).fill(0));
  for (const part of parts) {
    let best: { score: number; grid: number[][] } | undefined;
    for (let step = -4; step <= 4; step++) {
      const shift = step * 0.1 * sx;
      const grid = coverage(part, evenOdd, x0 - shift, y0, sx, sy, cols, rows, SUPERSAMPLE);
      const score = crisp(grid);
      if (!best || score > best.score) best = { score, grid };
    }
    const chosen = (best as { grid: number[][] }).grid;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        (total[r] as number[])[c] = Math.min(
          1,
          ((total[r] as number[])[c] as number) + ((chosen[r] as number[])[c] as number),
        );
      }
    }
  }
  return total;
}

function stemWidth(mark: Polygon[], cols: number, capPx: number): number {
  const columnWidth = MARK_WIDTH / cols;
  const grid = coverage(
    mark,
    false,
    0,
    0,
    columnWidth,
    MARK_HEIGHT / capPx,
    cols,
    capPx,
    SUPERSAMPLE,
  );
  const row = grid[Math.floor(capPx / 4)] as number[];
  let sum = 0;
  for (let i = 0; i < cols; i++) {
    const at = i * columnWidth;
    if (at > 9 && at < 15) {
      sum += contrast(row[i] as number, CONTRAST_K, CONTRAST_CENTER, CONTRAST_GAMMA);
    }
  }
  return sum * columnWidth;
}

// Picks the column count (base, or one either side) that keeps the middle strip full width.
function snapMarkColumns(mark: Polygon[], base: number, capPx: number): number {
  let best = base;
  let bestError = Number.POSITIVE_INFINITY;
  for (const candidate of [base, base - 1, base + 1]) {
    const error = Math.abs(stemWidth(mark, candidate, capPx) - MARK_STEM_UNITS);
    if (error < bestError) {
      best = candidate;
      bestError = error;
    }
  }
  return best;
}

/**
 * Ink per pixel (0..1, after contrast) for the whole banner. `aspect` is the
 * terminal cell width over height, `capPx` the wordmark's cap height in pixels.
 * Gap columns between mark and wordmark are 0.
 */
export function inkGrid(
  aspect: number,
  capPx = CAP_PX,
): {
  aspect: number;
  markCols: number;
  wordCols: number;
  rows: number[][];
} {
  const mark = parsePath(MARK_PATH);
  const word = parsePath(WORDMARK_PATH);
  // A half-block pixel is half as tall as a cell.
  const pixelRatio = 2 * aspect;
  const markCols = snapMarkColumns(mark, Math.round(MARK_WIDTH / pixelRatio), capPx);
  const markGrid = coverage(
    mark,
    false,
    0,
    0,
    MARK_WIDTH / markCols,
    MARK_HEIGHT / capPx,
    markCols,
    capPx,
    SUPERSAMPLE,
  );

  const wordUnit = (WORDMARK_BASELINE - WORDMARK_CAP_TOP) / capPx;
  const wordRows = capPx + 4;
  const wordWidth = WORDMARK_RIGHT - WORDMARK_LEFT;
  const wordCols = Math.round(wordWidth / wordUnit / pixelRatio);
  const wordGrid = hinted(
    letters(word),
    true,
    WORDMARK_LEFT,
    WORDMARK_CAP_TOP,
    wordWidth / wordCols,
    wordUnit,
    wordCols,
    wordRows,
  );

  const shade = (v: number): number => contrast(v, CONTRAST_K, CONTRAST_CENTER, CONTRAST_GAMMA);
  const rows: number[][] = [];
  for (let r = 0; r < wordRows; r++) {
    const markRow = markGrid[r] ?? new Array<number>(markCols).fill(0);
    rows.push([
      ...markRow.map(shade),
      ...new Array<number>(GAP_COLUMNS).fill(0),
      ...(wordGrid[r] as number[]).map(shade),
    ]);
  }
  return { aspect, markCols, wordCols, rows };
}
