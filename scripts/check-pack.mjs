// Packs every published package and checks each tarball has what its `files` lists, plus LICENSE, and no build cache.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const destination = mkdtempSync(path.join(tmpdir(), 'fullstory-pack-'));
const problems = [];
try {
  for (const group of ['packages', 'plugins']) {
    for (const name of readdirSync(group)) {
      const directory = path.join(group, name);
      const manifest = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
      execFileSync('pnpm', ['pack', '--pack-destination', destination], {
        cwd: directory,
        stdio: 'ignore',
      });
      const tarball = path.join(
        destination,
        `${manifest.name.replace('@', '').replace('/', '-')}-${manifest.version}.tgz`,
      );
      const entries = execFileSync('tar', ['tzf', tarball], { encoding: 'utf8' })
        .split('\n')
        .filter(Boolean)
        .map(entry => entry.replace(/^package\//, ''));
      const expected = [
        ...manifest.files.filter(file => !file.startsWith('!')),
        'LICENSE',
        'README.md',
      ];
      for (const file of expected) {
        if (!entries.some(entry => entry === file || entry.startsWith(`${file}/`))) {
          problems.push(`${manifest.name}: missing ${file}`);
        }
      }
      for (const entry of entries.filter(entry => entry.endsWith('.tsbuildinfo'))) {
        problems.push(`${manifest.name}: ships ${entry}`);
      }
    }
  }
} finally {
  rmSync(destination, { recursive: true, force: true });
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('Every package packs with its files.');
