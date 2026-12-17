import { randomUUID } from 'node:crypto';
import {
  chmod,
  mkdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { textOf } from './http.ts';

/** What the CLI keeps in `config.json`. Credentials never go here. */
export interface CliConfig {
  /** Org used when neither --org nor FULLSTORY_ORG is set. */
  defaultOrg?: string;
  /** Keys a newer CLI wrote. Kept so saving from an older CLI doesn't erase them. */
  [key: string]: unknown;
}

export const configFileName = 'config.json';

export class ConfigError extends Error {
  override name = 'ConfigError';
}

/**
 * Reads `config.json` from `configDir`. A missing or empty file is `{}`. Trims `defaultOrg` and drops
 * a blank one. Throws `ConfigError` if it can't be used.
 */
export async function loadConfig(configDir: string): Promise<CliConfig> {
  const path = join(configDir, configFileName);
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    // Node's message repeats the path, so only its code is added, as for a failed save.
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EISDIR') {
      throw new ConfigError(`${path} is a folder, not a config file. Move or remove it.`);
    }
    throw new ConfigError(
      code ? `Can't read ${path} (${code}).` : `Can't read ${path}: ${(error as Error).message}`,
    );
  }

  // Editors on Windows may add a byte order mark. An empty file is an empty config.
  text = text.replace(/^\uFEFF/, '');
  if (text.trim() === '') return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ConfigError(`${path} is not valid JSON. Fix or delete it.`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ConfigError(`${path} must contain a JSON object. Fix or delete it.`);
  }

  const config = parsed as CliConfig;
  if (config.defaultOrg !== undefined && typeof config.defaultOrg !== 'string') {
    throw new ConfigError(`"defaultOrg" in ${path} must be a string.`);
  }
  // Trimmed here, so every reader sees the same default org. A blank one is none.
  const { defaultOrg: savedOrg, ...rest } = config;
  const defaultOrg = textOf(savedOrg);
  return defaultOrg ? { ...rest, defaultOrg } : rest;
}

/**
 * Writes the whole config atomically, readable only by the current user. It replaces the file, so
 * pass the object from `loadConfig` with your change, or other keys are lost. Throws `ConfigError`
 * if it can't write.
 */
export async function saveConfig(configDir: string, config: CliConfig): Promise<void> {
  try {
    await writeConfig(configDir, config);
  } catch (error) {
    // Name config.json: the temporary file's random name means nothing to the reader.
    const shownPath = join(configDir, configFileName);
    const code = (error as NodeJS.ErrnoException).code;
    throw new ConfigError(
      code
        ? `Can't write ${shownPath} (${code}).`
        : `Can't write ${shownPath}: ${(error as Error).message}`,
      { cause: error },
    );
  }
}

async function writeConfig(configDir: string, config: CliConfig): Promise<void> {
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  const path = await linkTarget(join(configDir, configFileName));
  // A name nobody can guess, created fresh: a planted file or symlink can't take the write.
  const temporaryPath = join(dirname(path), `${configFileName}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporaryPath, `${JSON.stringify(config, null, 2)}\n`, {
      mode: 0o600,
      flag: 'wx',
    });
    await chmod(temporaryPath, 0o600);
    await rename(temporaryPath, path);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
}

/** Where a symlinked config.json points, so a save updates a dotfiles copy instead of replacing the link. */
async function linkTarget(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  // Missing, or a link (or chain of links) whose target doesn't exist yet: create the last
  // target, keep every link. The cap stops a loop.
  let current = path;
  for (let hop = 0; hop < 40; hop++) {
    try {
      const link = await readlink(current);
      // Relative links count from the link's real folder, which may itself be a symlink.
      const folder = await realpath(dirname(current)).catch(() => dirname(current));
      current = resolve(folder, link);
    } catch {
      return current;
    }
  }
  return current;
}
