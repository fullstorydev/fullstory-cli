import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { open, rm, stat } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LockTimeoutError, withLock } from '../src/auth/lock.ts';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open), rm: vi.fn(actual.rm), stat: vi.fn(actual.stat) };
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fullstory-lock-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('withLock', () => {
  it('runs one task at a time', async () => {
    const lockPath = join(dir, 'a.lock');
    let running = 0;
    let maxRunning = 0;
    const task = async () => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      await sleep(20);
      running--;
    };
    await Promise.all([1, 2, 3, 4].map(() => withLock(lockPath, task)));
    expect(maxRunning).toBe(1);
  });

  it("reports the task's error when removing the lock fails too", async () => {
    const locked = join(dir, 'locked');
    mkdirSync(locked);
    const lockPath = join(locked, 'c.lock');
    try {
      const attempt = withLock(lockPath, async () => {
        // The dir turns read-only, so the lock can't be removed after the task fails.
        chmodSync(locked, 0o500);
        throw new Error('the task failed');
      });
      await expect(attempt).rejects.toThrow('the task failed');
    } finally {
      chmodSync(locked, 0o700);
    }
  });

  it("keeps the task's result when removing the lock fails", async () => {
    const locked = join(dir, 'locked');
    mkdirSync(locked);
    const lockPath = join(locked, 'c.lock');
    try {
      const attempt = withLock(lockPath, async () => {
        // The dir turns read-only, so the lock can't be removed after the task worked.
        chmodSync(locked, 0o500);
        return 'saved';
      });
      await expect(attempt).resolves.toBe('saved');
    } finally {
      chmodSync(locked, 0o700);
    }
  });

  it('releases the lock when the task throws', async () => {
    const lockPath = join(dir, 'b.lock');
    await expect(withLock(lockPath, async () => Promise.reject(new Error('boom')))).rejects.toThrow(
      'boom',
    );
    await expect(withLock(lockPath, async () => 'ok')).resolves.toBe('ok');
  });

  it('takes over a lock older than the stale age', async () => {
    const lockPath = join(dir, 'c.lock');
    writeFileSync(lockPath, '999999');
    const old = new Date(Date.now() - 60_000);
    utimesSync(lockPath, old, old);
    await expect(withLock(lockPath, async () => 'ok')).resolves.toBe('ok');
  });

  it('removes a takeover guard left by a process that died, then takes the stale lock', async () => {
    const lockPath = join(dir, 'd.lock');
    const old = new Date(Date.now() - 60_000);
    for (const path of [lockPath, `${lockPath}.takeover`]) {
      writeFileSync(path, '999999');
      utimesSync(path, old, old);
    }
    await expect(withLock(lockPath, async () => 'ok', { timeoutMs: 2_000 })).resolves.toBe('ok');
    expect(existsSync(lockPath)).toBe(false);
    expect(existsSync(`${lockPath}.takeover`)).toBe(false);
  });

  it("takes over a stale lock even when its takeover guard can't be removed", async () => {
    const lockPath = join(dir, 'stuck.lock');
    writeFileSync(lockPath, '999999');
    const old = new Date(Date.now() - 60_000);
    utimesSync(lockPath, old, old);
    const { rm: realRm } =
      await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(rm).mockImplementation(async (path, options) => {
      if (String(path).endsWith('.takeover')) {
        throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
      }
      return realRm(path, options);
    });
    try {
      await expect(withLock(lockPath, async () => 'ok')).resolves.toBe('ok');
    } finally {
      vi.mocked(rm).mockImplementation(realRm);
    }
  });

  it("fails with the file error when a stale takeover guard can't be removed", async () => {
    const lockPath = join(dir, 'guarded.lock');
    const old = new Date(Date.now() - 60_000);
    for (const path of [lockPath, `${lockPath}.takeover`]) {
      writeFileSync(path, '999999');
      utimesSync(path, old, old);
    }
    const { rm: realRm } =
      await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(rm).mockImplementation(async (path, options) => {
      if (String(path).endsWith('.takeover')) {
        throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
      }
      return realRm(path, options);
    });
    try {
      await expect(withLock(lockPath, async () => 'ok', { timeoutMs: 2_000 })).rejects.toThrow(
        'operation not permitted',
      );
    } finally {
      vi.mocked(rm).mockImplementation(realRm);
    }
  });

  it("takes over a stale lock even when its takeover guard can't be closed", async () => {
    const lockPath = join(dir, 'unclosable.lock');
    writeFileSync(lockPath, '999999');
    const old = new Date(Date.now() - 60_000);
    utimesSync(lockPath, old, old);
    const { open: realOpen } =
      await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(open).mockImplementation(async (...args: Parameters<typeof realOpen>) => {
      const handle = await realOpen(...args);
      if (String(args[0]).endsWith('.takeover')) {
        const close = handle.close.bind(handle);
        handle.close = async () => {
          await close();
          throw Object.assign(new Error('input/output error'), { code: 'EIO' });
        };
      }
      return handle;
    });
    try {
      await expect(withLock(lockPath, async () => 'ok')).resolves.toBe('ok');
    } finally {
      vi.mocked(open).mockImplementation(realOpen);
    }
  });

  it('lets only one of two tasks take over the same stale lock', async () => {
    const lockPath = join(dir, 'race.lock');
    writeFileSync(lockPath, '999999');
    const old = new Date(Date.now() - 60_000);
    utimesSync(lockPath, old, old);
    const { stat: realStat } =
      await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    let calls = 0;
    // The second task sees the stale lock, then pauses while the first one takes it.
    vi.mocked(stat).mockImplementation(async path => {
      const info = await realStat(path);
      if (++calls === 2) await sleep(50);
      return info;
    });
    let running = 0;
    let maxRunning = 0;
    const task = async () => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      await sleep(100);
      running--;
    };
    try {
      await Promise.all([withLock(lockPath, task), withLock(lockPath, task)]);
    } finally {
      vi.mocked(stat).mockImplementation(realStat);
    }
    expect(maxRunning).toBe(1);
  });

  it('removes its lock file when writing the owner fails', async () => {
    const lockPath = join(dir, 'full.lock');
    const { open: realOpen } =
      await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(open).mockImplementationOnce(async (...args: Parameters<typeof realOpen>) => {
      const handle = await realOpen(...args);
      handle.writeFile = async () => {
        throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
      };
      return handle;
    });
    await expect(withLock(lockPath, async () => 'ok')).rejects.toThrow('no space left');
    expect(existsSync(lockPath)).toBe(false);
  });

  it('takes over an empty lock left by a process that died before writing to it', async () => {
    const lockPath = join(dir, 'empty.lock');
    writeFileSync(lockPath, '');
    const old = new Date(Date.now() - 5_000);
    utimesSync(lockPath, old, old);
    await expect(withLock(lockPath, async () => 'ok', { timeoutMs: 1_000 })).resolves.toBe('ok');
  });

  it('waits for a new empty lock, whose process may be writing to it', async () => {
    const lockPath = join(dir, 'new-empty.lock');
    writeFileSync(lockPath, '');
    await expect(withLock(lockPath, async () => 'ok', { timeoutMs: 300 })).rejects.toBeInstanceOf(
      LockTimeoutError,
    );
  });

  it('takes over at once a lock whose process is gone', async () => {
    const lockPath = join(dir, 'gone.lock');
    const gone = spawnSync(process.execPath, ['-e', '']).pid;
    writeFileSync(lockPath, `${gone} ${hostname()} token`);
    await expect(withLock(lockPath, async () => 'ok', { timeoutMs: 100 })).resolves.toBe('ok');
  });

  it('waits for a lock held by a process on another machine, which it cannot check', async () => {
    const lockPath = join(dir, 'remote.lock');
    const gone = spawnSync(process.execPath, ['-e', '']).pid;
    writeFileSync(lockPath, `${gone} another-host token`);
    await expect(withLock(lockPath, async () => 'ok', { timeoutMs: 100 })).rejects.toBeInstanceOf(
      LockTimeoutError,
    );
  });

  it('stops waiting when its signal is aborted, and leaves the held lock alone', async () => {
    const lockPath = join(dir, 'held.lock');
    writeFileSync(lockPath, `${process.pid} ${hostname()} holder`);
    const stop = new AbortController();
    const task = vi.fn(async () => 'ok');
    const reason = new Error('Stopped.');
    let abortedAt = 0;
    // About 50 ms into the fourth wait between attempts, which lasts 400 ms.
    setTimeout(() => {
      abortedAt = Date.now();
      stop.abort(reason);
    }, 400);
    await expect(withLock(lockPath, task, { timeoutMs: 10_000, signal: stop.signal })).rejects.toBe(
      reason,
    );
    expect(Date.now() - abortedAt).toBeLessThan(100);
    expect(task).not.toHaveBeenCalled();
    expect(readFileSync(lockPath, 'utf8')).toBe(`${process.pid} ${hostname()} holder`);
  });

  it('takes no lock when its signal is already aborted', async () => {
    const lockPath = join(dir, 'free.lock');
    const task = vi.fn(async () => 'ok');
    const reason = new Error('Stopped.');
    await expect(withLock(lockPath, task, { signal: AbortSignal.abort(reason) })).rejects.toBe(
      reason,
    );
    expect(task).not.toHaveBeenCalled();
    expect(existsSync(lockPath)).toBe(false);
  });

  it('removes the lock when the process exits in the middle of the task', () => {
    const lockPath = join(dir, 'exit.lock');
    const lockModule = new URL('../src/auth/lock.ts', import.meta.url).href;
    const script = `import { withLock } from ${JSON.stringify(lockModule)};
await withLock(${JSON.stringify(lockPath)}, async () => process.exit(130));`;
    const child = spawnSync(
      process.execPath,
      ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', script],
      { encoding: 'utf8' },
    );
    expect(child.status).toBe(130);
    expect(existsSync(lockPath)).toBe(false);
  });

  it('leaves alone a lock another process took over while the task ran', async () => {
    const lockPath = join(dir, 'taken.lock');
    await withLock(lockPath, async () => writeFileSync(lockPath, '1 other-host token'));
    expect(readFileSync(lockPath, 'utf8')).toBe('1 other-host token');
  });

  it('takes over a lock it cannot read once it is older than the stale age', async () => {
    const lockPath = join(dir, 'e.lock');
    writeFileSync(lockPath, '1 other-host token');
    chmodSync(lockPath, 0o000);
    const old = new Date(Date.now() - 60_000);
    utimesSync(lockPath, old, old);
    await expect(withLock(lockPath, async () => 'ok', { timeoutMs: 1_000 })).resolves.toBe('ok');
  });

  it('waits for a new lock it cannot read, whose process may still hold it', async () => {
    const lockPath = join(dir, 'f.lock');
    writeFileSync(lockPath, '1 other-host token');
    chmodSync(lockPath, 0o000);
    await expect(withLock(lockPath, async () => 'ok', { timeoutMs: 100 })).rejects.toBeInstanceOf(
      LockTimeoutError,
    );
  });

  it('gives up after the timeout', async () => {
    const lockPath = join(dir, 'd.lock');
    writeFileSync(lockPath, String(process.pid));
    await expect(withLock(lockPath, async () => 'ok', { timeoutMs: 100 })).rejects.toBeInstanceOf(
      LockTimeoutError,
    );
  });
});
