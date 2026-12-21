import { GAP_COLUMNS } from './logo.ts';
import { shapes } from './shapes.ts';

export interface BannerShape {
  aspect: number;
  // Wordmark cap height in pixels. The grid is capPx + 4 pixels tall, two per terminal line.
  capPx: number;
  markCols: number;
  wordCols: number;
  // Base64 of (capPx + 4) x (markCols + GAP_COLUMNS + wordCols) bytes, row-major, ink 0..255.
  ink: string;
}

const decoded = new WeakMap<BannerShape, Uint8Array>();

export function nearestShape(aspect: number, set: readonly BannerShape[] = shapes): BannerShape {
  let best = set[0];
  if (!best) throw new Error('no banner shapes');
  for (const candidate of set) {
    if (Math.abs(candidate.aspect - aspect) < Math.abs(best.aspect - aspect)) best = candidate;
  }
  return best;
}

// Ink at a grid cell, 0..1. Cells outside the grid are blank.
export function inkAt(shape: BannerShape, row: number, col: number): number {
  const width = shape.markCols + GAP_COLUMNS + shape.wordCols;
  if (row < 0 || row >= shape.capPx + 4 || col < 0 || col >= width) return 0;
  let bytes = decoded.get(shape);
  if (!bytes) {
    bytes = Uint8Array.from(Buffer.from(shape.ink, 'base64'));
    decoded.set(shape, bytes);
  }
  return (bytes[row * width + col] ?? 0) / 255;
}
