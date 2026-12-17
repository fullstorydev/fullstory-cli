import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigError, configFileName, loadConfig, saveConfig } from '../src/config.ts';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readFile: vi.fn(actual.readFile) };
});

let configDir: string;

beforeEach(async () => {
  configDir = join(await mkdtemp(join(tmpdir(), 'fullstory-config-')), 'fullstory');
});

afterEach(async () => {
  await rm(join(configDir, '..'), { recursive: true, force: true });
});

describe('config', () => {
  it('is empty when no file exists', async () => {
    expect(await loadConfig(configDir)).toEqual({});
  });

  it('round-trips and is readable only by the current user', async () => {
    await saveConfig(configDir, { defaultOrg: 'o-1G1-na1' });

    expect(await loadConfig(configDir)).toEqual({ defaultOrg: 'o-1G1-na1' });
    const mode = (await stat(join(configDir, configFileName))).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it('trims the default org, and drops a blank one, so every reader sees the same value', async () => {
    await mkdir(configDir, { recursive: true });
    const path = join(configDir, configFileName);
    await writeFile(path, JSON.stringify({ defaultOrg: ' o-1-na1 ', other: 1 }));
    expect(await loadConfig(configDir)).toEqual({ defaultOrg: 'o-1-na1', other: 1 });
    await writeFile(path, JSON.stringify({ defaultOrg: '  ', other: 1 }));
    expect(await loadConfig(configDir)).toEqual({ other: 1 });
  });

  it('writes formatted JSON', async () => {
    await saveConfig(configDir, { defaultOrg: 'o-1' });
    expect(await readFile(join(configDir, configFileName), 'utf8')).toBe(
      '{\n  "defaultOrg": "o-1"\n}\n',
    );
  });

  it.each([
    ['not json', 'is not valid JSON'],
    ['[]', 'must contain a JSON object'],
    ['null', 'must contain a JSON object'],
    ['{"defaultOrg": 1}', 'must be a string'],
  ])('rejects %s', async (content, message) => {
    await saveConfig(configDir, {});
    await writeFile(join(configDir, configFileName), content);

    const load = loadConfig(configDir);
    await expect(load).rejects.toThrow(ConfigError);
    await expect(load).rejects.toThrow(message);
  });

  it('says a folder in place of config.json must be moved', async () => {
    await mkdir(join(configDir, configFileName), { recursive: true });
    const load = loadConfig(configDir);
    await expect(load).rejects.toThrow(ConfigError);
    await expect(load).rejects.toThrow(
      `${join(configDir, configFileName)} is a folder, not a config file. Move or remove it.`,
    );
  });

  it.each([
    ['an empty file', ''],
    ['a byte order mark', '\uFEFF'],
  ])('reads %s as an empty config', async (_name, content) => {
    await saveConfig(configDir, {});
    await writeFile(join(configDir, configFileName), content);
    expect(await loadConfig(configDir)).toEqual({});
  });

  it('reads JSON after a byte order mark', async () => {
    await saveConfig(configDir, {});
    await writeFile(join(configDir, configFileName), '\uFEFF{"defaultOrg": "o-1"}');
    expect(await loadConfig(configDir)).toEqual({ defaultOrg: 'o-1' });
  });

  it('writes through a symlinked config.json and keeps the link', async () => {
    const target = join(configDir, '..', 'dotfiles.json');
    await mkdir(configDir, { recursive: true });
    await writeFile(target, '{}');
    await symlink(target, join(configDir, configFileName));

    await saveConfig(configDir, { defaultOrg: 'o-1' });

    expect((await lstat(join(configDir, configFileName))).isSymbolicLink()).toBe(true);
    expect(JSON.parse(await readFile(target, 'utf8'))).toEqual({ defaultOrg: 'o-1' });
  });

  it('creates the target of a dangling config.json link and keeps the link', async () => {
    const target = join(configDir, '..', 'not-yet.json');
    await mkdir(configDir, { recursive: true });
    await symlink(target, join(configDir, configFileName));

    await saveConfig(configDir, { defaultOrg: 'o-1' });

    expect((await lstat(join(configDir, configFileName))).isSymbolicLink()).toBe(true);
    expect(JSON.parse(await readFile(target, 'utf8'))).toEqual({ defaultOrg: 'o-1' });
  });

  it('follows a chain of dangling links to the last target and keeps every link', async () => {
    const target = join(configDir, 'c.json');
    await mkdir(configDir, { recursive: true });
    await symlink('c.json', join(configDir, 'b.json'));
    await symlink('b.json', join(configDir, configFileName));

    await saveConfig(configDir, { defaultOrg: 'o-1' });

    expect((await lstat(join(configDir, 'b.json'))).isSymbolicLink()).toBe(true);
    expect(JSON.parse(await readFile(target, 'utf8'))).toEqual({ defaultOrg: 'o-1' });
  });

  it('resolves a relative dangling link from the real folder when the config dir is a symlink', async () => {
    const realFolder = join(configDir, '..', 'dotfiles', 'fullstory');
    const linkedDir = join(configDir, '..', 'linked-config');
    await mkdir(realFolder, { recursive: true });
    await mkdir(join(realFolder, '..', 'shared'), { recursive: true });
    await symlink(realFolder, linkedDir);
    await symlink('../shared/c.json', join(realFolder, configFileName));

    await saveConfig(linkedDir, { defaultOrg: 'o-1' });

    const target = join(realFolder, '..', 'shared', 'c.json');
    expect(JSON.parse(await readFile(target, 'utf8'))).toEqual({ defaultOrg: 'o-1' });
  });

  it('names config.json, not its temporary file, when the save fails', async () => {
    await mkdir(configDir, { recursive: true });
    await chmod(configDir, 0o500);
    try {
      await expect(saveConfig(configDir, { defaultOrg: 'o-1' })).rejects.toThrow(
        new ConfigError(`Can't write ${join(configDir, configFileName)} (EACCES).`),
      );
    } finally {
      await chmod(configDir, 0o700);
    }
  });

  it('names config.json when the config dir cannot be created', async () => {
    const parent = join(configDir, '..');
    await chmod(parent, 0o500);
    try {
      await expect(saveConfig(configDir, { defaultOrg: 'o-1' })).rejects.toThrow(
        new ConfigError(`Can't write ${join(configDir, configFileName)} (EACCES).`),
      );
    } finally {
      await chmod(parent, 0o700);
    }
  });

  it('names config.json when its symlink loops', async () => {
    await mkdir(configDir, { recursive: true });
    await symlink(configFileName, join(configDir, configFileName));
    await expect(saveConfig(configDir, { defaultOrg: 'o-1' })).rejects.toThrow(
      new ConfigError(`Can't write ${join(configDir, configFileName)} (ELOOP).`),
    );
  });

  it('names config.json when the config cannot be turned into JSON', async () => {
    await expect(saveConfig(configDir, { count: 1n })).rejects.toThrow(
      new ConfigError(
        `Can't write ${join(configDir, configFileName)}: Do not know how to serialize a BigInt`,
      ),
    );
    expect(await readdir(configDir)).toEqual([]);
  });

  it('leaves no temporary file behind', async () => {
    await saveConfig(configDir, { defaultOrg: 'o-1' });
    await saveConfig(configDir, { defaultOrg: 'o-2' });
    expect(await readdir(configDir)).toEqual([configFileName]);
  });

  it('keeps keys it does not know, so an older CLI does not erase them', async () => {
    await saveConfig(configDir, {});
    await writeFile(join(configDir, configFileName), '{"defaultOrg": "o-1", "telemetry": false}');

    const config = await loadConfig(configDir);
    await saveConfig(configDir, { ...config, defaultOrg: 'o-2' });

    expect(await loadConfig(configDir)).toEqual({ defaultOrg: 'o-2', telemetry: false });
  });

  it("keeps Node's message for a read error without a code", async () => {
    vi.mocked(readFile).mockRejectedValueOnce(new Error('the disk went away'));
    await expect(loadConfig(configDir)).rejects.toMatchObject({
      message: `Can't read ${join(configDir, configFileName)}: the disk went away`,
    });
  });

  it('reports a file it cannot read as a config error with the path', async () => {
    await saveConfig(configDir, {});
    await chmod(join(configDir, configFileName), 0o000);

    const load = loadConfig(configDir);
    await expect(load).rejects.toThrow(ConfigError);
    // The path once, then the code, as for a failed save.
    await expect(load).rejects.toMatchObject({
      message: `Can't read ${join(configDir, configFileName)} (EACCES).`,
    });
  });
});
