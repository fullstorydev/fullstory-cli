import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

/** Directories under packages/ and plugins/ that hold a package. Skips stray files and leftovers from other branches. */
export function packageDirectories() {
  return ['packages', 'plugins'].flatMap(group =>
    readdirSync(group)
      .map(name => path.join(group, name))
      .filter(directory => existsSync(path.join(directory, 'package.json'))),
  );
}
