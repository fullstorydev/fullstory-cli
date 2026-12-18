import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ExitCode } from '../src/exit-codes.ts';
import { readJsonObject } from '../src/json-file.ts';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fullstory-json-file-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function fileWith(text: string): string {
  const path = join(dir, 'spec.json');
  writeFileSync(path, text);
  return path;
}

describe('readJsonObject', () => {
  it('reads a JSON object', async () => {
    await expect(readJsonObject(fileWith('{"a":1}'))).resolves.toEqual({ a: 1 });
  });

  it('ignores a leading byte order mark', async () => {
    await expect(readJsonObject(fileWith('\uFEFF{"a":1}'))).resolves.toEqual({ a: 1 });
  });

  it.each([
    ['a list', '[{"a":1}]'],
    ['a string', '"a"'],
    ['null', 'null'],
  ])('rejects %s with exit 4', async (_name, text) => {
    const path = fileWith(text);
    await expect(readJsonObject(path)).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
      message: `${JSON.stringify(path)} must contain a JSON object.`,
    });
  });

  it('rejects text that is not JSON with exit 4', async () => {
    const path = fileWith('nope');
    await expect(readJsonObject(path)).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
      message: `${JSON.stringify(path)} is not valid JSON.`,
    });
  });

  it('names the path once when it cannot read the file', async () => {
    const path = join(dir, 'missing.json');
    await expect(readJsonObject(path)).rejects.toMatchObject({
      exitCode: ExitCode.Usage,
      message: `Can't read ${JSON.stringify(path)}: ENOENT: no such file or directory.`,
    });
  });

  it('keeps the reason without the step that failed when it reads a directory', async () => {
    await expect(readJsonObject(dir)).rejects.toMatchObject({
      exitCode: ExitCode.Usage,
      message: `Can't read ${JSON.stringify(dir)}: EISDIR: illegal operation on a directory.`,
    });
  });

  it('quotes a path with characters that do not show', async () => {
    await expect(readJsonObject(join(dir, 'a\nb.json'))).rejects.toMatchObject({
      message: expect.stringContaining('a\\nb.json"'),
    });
  });
});
