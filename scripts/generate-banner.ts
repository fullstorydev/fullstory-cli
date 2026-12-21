// Writes packages/core/src/banner/shapes.ts. Run after changing the logo or the raster settings.
import { writeFileSync } from 'node:fs';
import { generateShapesSource } from '../packages/core/src/banner/generate.ts';

writeFileSync(
  new URL('../packages/core/src/banner/shapes.ts', import.meta.url),
  generateShapesSource(),
);
