import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LockTimeoutError, withLock } from '../src/auth/lock.ts';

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

  it('releases the lock when the task throws', async () => {
    const lockPath = join(dir, 'b.lock');
    await expect(withLock(lockPath, async () => Promise.reject(new Error('boom')))).rejects.toThrow(
      'boom',
    );
    await expect(withLock(lockPath, async () => 'ok')).resolves.toBe('ok');
  });

  it('takes over a lock left by a process that died', async () => {
    const lockPath = join(dir, 'c.lock');
    writeFileSync(lockPath, '999999');
    const old = new Date(Date.now() - 60_000);
    utimesSync(lockPath, old, old);
    await expect(withLock(lockPath, async () => 'ok')).resolves.toBe('ok');
  });

  it('gives up after the timeout', async () => {
    const lockPath = join(dir, 'd.lock');
    writeFileSync(lockPath, String(process.pid));
    await expect(withLock(lockPath, async () => 'ok', { timeoutMs: 100 })).rejects.toBeInstanceOf(
      LockTimeoutError,
    );
  });
});
