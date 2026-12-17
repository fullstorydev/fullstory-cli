import { randomBytes } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { open, readFile, rm, stat } from 'node:fs/promises';
import { hostname } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';

export interface LockOptions {
  /** How long to wait for another process to finish. */
  timeoutMs?: number | undefined;
  /** Stops the wait, as on Ctrl-C. */
  signal?: AbortSignal | undefined;
}

export class LockTimeoutError extends Error {
  override name = 'LockTimeoutError';
}

// A lock older than this is from a process that died, so it is taken over.
const staleMs = 30_000;
// A takeover takes microseconds, so a guard this old belongs to a process that died during one.
const takeoverStaleMs = 5_000;
// Writing the owner takes microseconds, so an empty lock this old was abandoned.
const emptyStaleMs = 2_000;

/**
 * Runs `task` while holding a lock file, so only one CLI process at a time does it.
 * Agents often run several commands at once, and the server cancels a login when two of them
 * use the same refresh token.
 */
export async function withLock<T>(
  lockPath: string,
  task: () => Promise<T>,
  options: LockOptions = {},
): Promise<T> {
  const deadline = Date.now() + (options.timeoutMs ?? 20_000);
  // Says who holds the lock, so others can tell when that process is gone.
  const owner = `${process.pid} ${hostname()} ${randomBytes(8).toString('hex')}`;

  for (let attempt = 0; ; attempt++) {
    options.signal?.throwIfAborted();
    try {
      const handle = await open(lockPath, 'wx', 0o600);
      await handle
        .writeFile(owner)
        .finally(() => handle.close())
        .catch(async (writeError: unknown) => {
          // An empty lock names no process, so nobody could tell it was abandoned. Don't leave one.
          await rm(lockPath, { force: true });
          throw writeError;
        });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (await removeIfStale(lockPath)) continue;
      if (Date.now() > deadline) throw new LockTimeoutError(`Timed out waiting for ${lockPath}`);
      // Stopped mid-wait, it throws the abort reason, as before an attempt.
      await sleep(Math.min(50 * 2 ** attempt, 500), undefined, { signal: options.signal }).catch(
        error => {
          options.signal?.throwIfAborted();
          throw error;
        },
      );
    }
  }

  // `process.exit`, as on Ctrl-C, skips `finally`, so the lock is removed on exit too.
  const releaseOnExit = () => releaseSync(lockPath, owner);
  process.once('exit', releaseOnExit);
  try {
    return await task();
  } finally {
    process.off('exit', releaseOnExit);
    // The task's outcome stands either way: its work is done or its error is the one to report.
    // A lock left behind frees itself, since its process is gone or it goes stale.
    await release(lockPath, owner).catch(() => {});
  }
}

/** The file that lets one process at a time take over a stale lock. */
export function takeoverGuardPath(lockPath: string): string {
  return `${lockPath}.takeover`;
}

/**
 * Removes a stale lock. A guard file lets one process at a time do it: otherwise two could see
 * the same stale lock, and the second would remove the lock the first just took.
 */
async function removeIfStale(lockPath: string): Promise<boolean> {
  const guardPath = takeoverGuardPath(lockPath);
  let guard: Awaited<ReturnType<typeof open>>;
  try {
    guard = await open(guardPath, 'wx', 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    if (await isOlderThan(guardPath, takeoverStaleMs)) await rm(guardPath, { force: true });
    return false;
  }
  try {
    if (!(await isStale(lockPath))) return false;
    await rm(lockPath, { force: true });
    return true;
  } finally {
    // The takeover is done by now. A guard left behind goes stale on its own.
    await guard.close().catch(() => {});
    await rm(guardPath, { force: true }).catch(() => {});
  }
}

async function isStale(lockPath: string): Promise<boolean> {
  // Gone already: the next attempt takes it.
  const info = await stat(lockPath).catch(() => undefined);
  if (!info) return false;
  const age = Date.now() - info.mtimeMs;
  if (age > staleMs) return true;
  // A lock that can't be read names no owner, so only its age frees it.
  const owner = await readFile(lockPath, 'utf8').catch(() => undefined);
  if (owner === undefined) return false;
  // An empty lock belongs to a process that died before writing its name: writing takes microseconds.
  return (owner === '' && age > emptyStaleMs) || ownerIsGone(owner);
}

/** Only a process on this machine can be checked. Anything else waits for the lock to age. */
function ownerIsGone(owner: string): boolean {
  const [pidText, host] = owner.split(' ');
  const pid = Number(pidText);
  if (!Number.isInteger(pid) || pid <= 0 || host !== hostname()) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

async function isOlderThan(path: string, ageMs: number): Promise<boolean> {
  try {
    return Date.now() - (await stat(path)).mtimeMs > ageMs;
  } catch {
    return false;
  }
}

/** Removes the lock only if it is still ours. Another process may have taken over a slow task. */
async function release(lockPath: string, owner: string): Promise<void> {
  const current = await readFile(lockPath, 'utf8').catch(() => undefined);
  if (current === owner) await rm(lockPath, { force: true });
}

function releaseSync(lockPath: string, owner: string): void {
  try {
    if (readFileSync(lockPath, 'utf8') === owner) rmSync(lockPath, { force: true });
  } catch {
    // Already gone.
  }
}
