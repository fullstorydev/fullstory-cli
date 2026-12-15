import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { EnvVar } from './env.ts';
import { isFalse, isPersonAtTerminal, type OutputMode, type Terminal } from './output.ts';

type Env = Readonly<Record<string, string | undefined>>;

const hourInMs = 60 * 60 * 1000;
const dayInMs = 24 * hourInMs;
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
  now?: number;
  fetchLatest?: (packageName: string, signal?: AbortSignal) => Promise<string | undefined>;
  /** Stops a fetch still running, for example when the command failed. */
  signal?: AbortSignal;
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

// The notice prints this value, so accept only a plain version, never terminal escape codes.
const versionPattern = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

async function fetchLatestFromNpm(
  packageName: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const timeout = AbortSignal.timeout(fetchTimeoutMs);
  const response = await fetch(`https://registry.npmjs.org/-/package/${packageName}/dist-tags`, {
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
  });
  if (!response.ok) return undefined;
  const tags = (await response.json()) as { latest?: unknown };
  return typeof tags.latest === 'string' ? tags.latest : undefined;
}

function isPastTime(time: unknown, now: number): boolean {
  return typeof time === 'number' && Number.isFinite(time) && time <= now;
}

async function readState(path: string): Promise<UpdateState> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
    const isObject = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
    return isObject ? (parsed as UpdateState) : {};
  } catch {
    return {};
  }
}

async function writeState(cacheDir: string, path: string, state: UpdateState): Promise<void> {
  await mkdir(cacheDir, { recursive: true });
  await writeFile(path, `${JSON.stringify(state)}\n`);
}

/** Abort reason for a check whose command failed: forget the attempt so the next run tries again. */
export const retryLater = 'retry-later';

/** Abort reason when npm was too slow: try again in an hour, and use the cached version meanwhile. */
export const tooSlow = 'too-slow';

/**
 * Checks npm about once a day and returns the notice to show, if one is due. It checks again
 * sooner after a command that failed before npm answered, or when npm hadn't answered by the time
 * the command finished; a fetch timeout waits the full day. Call `recordNotice` once the notice is
 * shown, so a failed command doesn't use up the day's notice. Never throws.
 */
export async function runUpdateCheck(options: UpdateCheckOptions): Promise<string | undefined> {
  const { cacheDir, packageName, currentVersion } = options;
  const now = options.now ?? Date.now();
  const fetchLatest = options.fetchLatest ?? fetchLatestFromNpm;
  const path = join(cacheDir, stateFileName);

  try {
    const state = await readState(path);
    // A time that is not a number or lies in the future (a clock set ahead once) would block the
    // check until that date. Forget it.
    if (!isPastTime(state.checkedAt, now)) delete state.checkedAt;
    if (!isPastTime(state.notifiedAt, now)) delete state.notifiedAt;

    if (now - (state.checkedAt ?? 0) >= dayInMs) {
      const previousCheck = state.checkedAt;
      state.checkedAt = now;
      // Save first: if the cache can't be written, stop rather than fetch and notify on every run.
      await writeState(cacheDir, path, state);
      const latest = await fetchLatest(packageName, options.signal).catch(() => undefined);
      if (options.signal?.reason === retryLater) {
        if (previousCheck === undefined) delete state.checkedAt;
        else state.checkedAt = previousCheck;
        await writeState(cacheDir, path, state);
        return undefined;
      }
      if (options.signal?.reason === tooSlow) state.checkedAt = now - dayInMs + hourInMs;
      if (latest) state.latest = latest;
    }

    const due = now - (state.notifiedAt ?? 0) >= dayInMs;
    const plainVersion = typeof state.latest === 'string' && versionPattern.test(state.latest);
    await writeState(cacheDir, path, state);
    if (!state.latest || !plainVersion || !due || !isOutdated(currentVersion, state.latest)) {
      return undefined;
    }
    return (
      `Fullstory CLI ${state.latest} is available (you have ${currentVersion}). ` +
      `Update with your package manager, for example: npm install -g ${packageName}`
    );
  } catch {
    // An update notice is never worth failing a command for.
    return undefined;
  }
}

/** Remembers that today's notice was shown. Never throws. */
export async function recordNotice(cacheDir: string, now = Date.now()): Promise<void> {
  const path = join(cacheDir, stateFileName);
  try {
    const state = await readState(path);
    state.notifiedAt = now;
    await writeState(cacheDir, path, state);
  } catch {
    // Worst case the notice shows again later today.
  }
}
