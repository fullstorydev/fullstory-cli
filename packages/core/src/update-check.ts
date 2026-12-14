import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { EnvVar } from './env.ts';
import { isFalse, isPersonAtTerminal, type OutputMode, type Terminal } from './output.ts';

type Env = Readonly<Record<string, string | undefined>>;

const dayInMs = 24 * 60 * 60 * 1000;
const fetchTimeoutMs = 1500;
const stateFileName = 'update-check.json';

interface UpdateState {
  checkedAt?: number;
  latest?: string;
  notifiedAt?: number;
}

export interface UpdateCheckOptions {
  cacheDir: string;
  packageName: string;
  currentVersion: string;
  notify: (message: string) => void;
  now?: number;
  fetchLatest?: (packageName: string) => Promise<string | undefined>;
}

/** Only a person at a terminal sees the notice. Agents, pipes, JSON, CI and npx never do. */
export function shouldCheckForUpdates(
  env: Env,
  mode: OutputMode,
  terminal: Terminal,
  currentVersion: string,
): boolean {
  if (env[EnvVar.NoUpdateCheck]?.trim() && !isFalse(env[EnvVar.NoUpdateCheck])) return false;
  // Unreleased builds have nothing to compare against.
  if (currentVersion === '0.0.0') return false;
  // npx always runs the latest version.
  if (env.npm_command === 'exec') return false;
  return isPersonAtTerminal(mode, terminal);
}

function parseVersion(version: string): [number, number] | undefined {
  const match = /^(\d+)\.(\d+)\.\d+/.exec(version);
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2])];
}

/** Patch releases don't trigger a notice, only a newer minor or major. */
export function isOutdated(currentVersion: string, latestVersion: string): boolean {
  const current = parseVersion(currentVersion);
  const latest = parseVersion(latestVersion);
  if (!current || !latest) return false;
  const [currentMajor, currentMinor] = current;
  const [latestMajor, latestMinor] = latest;
  return latestMajor > currentMajor || (latestMajor === currentMajor && latestMinor > currentMinor);
}

async function fetchLatestFromNpm(packageName: string): Promise<string | undefined> {
  const response = await fetch(`https://registry.npmjs.org/-/package/${packageName}/dist-tags`, {
    signal: AbortSignal.timeout(fetchTimeoutMs),
  });
  if (!response.ok) return undefined;
  const tags = (await response.json()) as { latest?: unknown };
  return typeof tags.latest === 'string' ? tags.latest : undefined;
}

async function readState(path: string): Promise<UpdateState> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
    return typeof parsed === 'object' && parsed !== null ? (parsed as UpdateState) : {};
  } catch {
    return {};
  }
}

async function writeState(cacheDir: string, path: string, state: UpdateState): Promise<void> {
  await mkdir(cacheDir, { recursive: true });
  await writeFile(path, `${JSON.stringify(state)}\n`);
}

/** Checks npm at most once a day and prints a notice at most once a day. Never throws. */
export async function runUpdateCheck(options: UpdateCheckOptions): Promise<void> {
  const { cacheDir, packageName, currentVersion, notify } = options;
  const now = options.now ?? Date.now();
  const fetchLatest = options.fetchLatest ?? fetchLatestFromNpm;
  const path = join(cacheDir, stateFileName);

  try {
    const state = await readState(path);

    if (now - (state.checkedAt ?? 0) >= dayInMs) {
      state.checkedAt = now;
      const latest = await fetchLatest(packageName).catch(() => undefined);
      if (latest) state.latest = latest;
    }

    const due = now - (state.notifiedAt ?? 0) >= dayInMs;
    if (state.latest && due && isOutdated(currentVersion, state.latest)) {
      notify(
        `Fullstory CLI ${state.latest} is available (you have ${currentVersion}). ` +
          `Update with your package manager, for example: npm install -g ${packageName}`,
      );
      state.notifiedAt = now;
    }

    await writeState(cacheDir, path, state);
  } catch {
    // An update notice is never worth failing a command for.
  }
}
