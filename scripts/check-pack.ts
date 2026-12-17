// Packs every published package and checks each tarball has its entry points, what `files` lists, a LICENSE, and no build cache or source maps.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { packageDirectories } from './packages.ts';

type Manifest = {
  name: string;
  version: string;
  files: string[];
  bin?: unknown;
  main?: unknown;
  exports?: unknown;
  oclif?: { commands?: unknown; hooks?: unknown };
};

/** Paths the package needs at runtime: bin, main, every exports target, and the oclif commands and hook targets. */
function entryPoints(manifest: Manifest): string[] {
  const targets: string[] = [];
  const collect = (value: unknown): void => {
    if (typeof value === 'string') targets.push(value);
    else if (value && typeof value === 'object') Object.values(value).forEach(collect);
  };
  collect(manifest.bin);
  collect(manifest.main);
  collect(manifest.exports);
  targets.push(...oclifTargets(manifest.oclif?.commands), ...oclifTargets(manifest.oclif?.hooks));
  return targets.map(target => target.replace(/^\.\//, ''));
}

/**
 * Paths an oclif setting points at (files, or the commands folder): a path, a list, a
 * `{ target, identifier }` object, or a map of those for hooks. Other fields, like `identifier` or
 * `strategy`, aren't paths.
 */
function oclifTargets(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(oclifTargets);
  if (!value || typeof value !== 'object') return [];
  if ('target' in value) return typeof value.target === 'string' ? [value.target] : [];
  return Object.values(value).flatMap(oclifTargets);
}

const destination = mkdtempSync(path.join(tmpdir(), 'fullstory-pack-'));
const problems: string[] = [];
try {
  for (const directory of packageDirectories()) {
    const manifest: Manifest = JSON.parse(
      readFileSync(path.join(directory, 'package.json'), 'utf8'),
    );
    try {
      execFileSync('pnpm', ['pack', '--pack-destination', destination], {
        cwd: directory,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'inherit'],
      });
    } catch (error) {
      // Build errors from prepack (tsc, oclif) go to stdout.
      console.error((error as { stdout?: string }).stdout ?? '');
      problems.push(`${manifest.name}: pnpm pack failed`);
      continue;
    }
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
      ...entryPoints(manifest),
      // oclif loads commands much faster from the generated manifest.
      ...(manifest.oclif?.commands ? ['oclif.manifest.json'] : []),
      'LICENSE',
      'README.md',
    ];
    for (const file of expected) {
      if (!entries.some(entry => entry === file || entry.startsWith(`${file}/`))) {
        problems.push(`${manifest.name}: missing ${file}`);
      }
    }
    for (const entry of entries.filter(entry => /\.(tsbuildinfo|map)$/.test(entry))) {
      problems.push(`${manifest.name}: ships ${entry}`);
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
