// Deletes every package's build output, so files renamed or deleted in src don't linger in dist.
import { rmSync } from 'node:fs';
import path from 'node:path';
import { packageDirectories } from './packages.mjs';

for (const directory of packageDirectories()) {
  rmSync(path.join(directory, 'dist'), { recursive: true, force: true });
}
