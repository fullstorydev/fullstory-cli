import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveOutputMode } from '../src/output.ts';
import {
  isOutdated,
  recordNotice,
  runUpdateCheck,
  shouldCheckForUpdates,
} from '../src/update-check.ts';

const terminal = { stdinIsTTY: true, stdoutIsTTY: true };
const person = resolveOutputMode({}, terminal, false);
const day = 24 * 60 * 60 * 1000;

describe('shouldCheckForUpdates', () => {
  it('checks for a person at a terminal on a released version', () => {
    expect(shouldCheckForUpdates({}, person, terminal, '1.2.0')).toBe(true);
  });

  it.each([
    ['FULLSTORY_NO_UPDATE_CHECK is set', { FULLSTORY_NO_UPDATE_CHECK: '1' }],
    ['it runs through npx', { npm_command: 'exec' }],
  ])('skips when %s', (_reason, env) => {
    expect(shouldCheckForUpdates(env, person, terminal, '1.2.0')).toBe(false);
  });

  it.each(['0', 'false', ' '])('still checks when FULLSTORY_NO_UPDATE_CHECK is %j', value => {
    expect(
      shouldCheckForUpdates({ FULLSTORY_NO_UPDATE_CHECK: value }, person, terminal, '1.2.0'),
    ).toBe(true);
  });

  it('skips unreleased builds', () => {
    expect(shouldCheckForUpdates({}, person, terminal, '0.0.0')).toBe(false);
  });

  it('skips agents, pipes, JSON and CI', () => {
    const pipe = { stdinIsTTY: true, stdoutIsTTY: false };
    expect(shouldCheckForUpdates({}, resolveOutputMode({}, pipe, false), pipe, '1.2.0')).toBe(
      false,
    );
    for (const env of [{ CLAUDECODE: '1' }, { CI: 'true' }]) {
      expect(
        shouldCheckForUpdates(env, resolveOutputMode(env, terminal, false), terminal, '1.2.0'),
      ).toBe(false);
    }
    expect(
      shouldCheckForUpdates({}, resolveOutputMode({}, terminal, true), terminal, '1.2.0'),
    ).toBe(false);
  });
});

describe('isOutdated', () => {
  it.each([
    ['1.2.0', '1.2.5', false],
    ['1.2.0', '1.3.0', true],
    ['1.2.0', '2.0.0', true],
    ['1.3.0', '1.2.0', false],
    ['1.2.0', 'not-a-version', false],
  ])('%s against latest %s is %s', (current, latest, expected) => {
    expect(isOutdated(current, latest)).toBe(expected);
  });
});

describe('runUpdateCheck', () => {
  let cacheDir: string;

  beforeEach(() => {
    cacheDir = mkdtempSync(join(tmpdir(), 'fullstory-update-'));
  });

  // Shows the notice the way BaseCommand does, and returns a mock of what was shown.
  async function run(now: number, fetchLatest: (name: string) => Promise<string | undefined>) {
    const notify = vi.fn<(message: string) => void>();
    const notice = await runUpdateCheck({
      cacheDir,
      packageName: '@fullstory/cli',
      currentVersion: '1.2.0',
      now,
      fetchLatest,
    });
    if (notice) {
      notify(notice);
      await recordNotice(cacheDir, now);
    }
    return notify;
  }

  it('keeps the notice for a later run when it was not shown', async () => {
    const options = {
      cacheDir,
      packageName: '@fullstory/cli',
      currentVersion: '1.2.0',
      fetchLatest: async () => '1.3.0',
    };
    // The command failed, so the notice was never shown or recorded.
    expect(await runUpdateCheck({ ...options, now: day })).toContain('1.3.0');
    expect(await runUpdateCheck({ ...options, now: day + 60_000 })).toContain('1.3.0');
  });

  it('fetches once, notifies, and stays quiet for the rest of the day', async () => {
    const fetchLatest = vi.fn(async () => '1.3.0');

    const first = await run(day, fetchLatest);
    expect(first).toHaveBeenCalledWith(expect.stringContaining('1.3.0 is available'));

    const later = await run(day + 60_000, fetchLatest);
    expect(later).not.toHaveBeenCalled();
    expect(fetchLatest).toHaveBeenCalledTimes(1);
  });

  it('checks again after a day', async () => {
    const fetchLatest = vi.fn(async () => '1.2.0');
    await run(day, fetchLatest);
    await run(2 * day, fetchLatest);
    expect(fetchLatest).toHaveBeenCalledTimes(2);
  });

  it('stays quiet when the latest is only a patch ahead', async () => {
    const notify = await run(day, async () => '1.2.9');
    expect(notify).not.toHaveBeenCalled();
  });

  it('records the attempt when npm is unreachable, so it does not retry on every run', async () => {
    const fetchLatest = vi.fn(async () => {
      throw new Error('offline');
    });
    await run(day, fetchLatest);
    await run(day + 60_000, fetchLatest);
    expect(fetchLatest).toHaveBeenCalledTimes(1);
  });

  it('neither fetches nor notifies when the cache cannot be written', async () => {
    // A file where the cache folder should be makes every write fail.
    const blocked = join(cacheDir, 'blocked');
    writeFileSync(blocked, '');
    const fetchLatest = vi.fn(async () => '2.0.0');
    const notice = await runUpdateCheck({
      cacheDir: blocked,
      packageName: '@fullstory/cli',
      currentVersion: '1.2.0',
      now: day,
      fetchLatest,
    });
    expect(fetchLatest).not.toHaveBeenCalled();
    expect(notice).toBeUndefined();
  });

  it('ignores a latest version that is not a plain version', async () => {
    const notify = await run(day, async () => '9.0.0\u001b]0;pwned\u0007');
    expect(notify).not.toHaveBeenCalled();
  });

  it('passes the abort signal to the fetch', async () => {
    const controller = new AbortController();
    const fetchLatest = vi.fn(async (_name: string, signal?: AbortSignal) => {
      expect(signal).toBe(controller.signal);
      return undefined;
    });
    await runUpdateCheck({
      cacheDir,
      packageName: '@fullstory/cli',
      currentVersion: '1.2.0',
      now: day,
      fetchLatest,
      signal: controller.signal,
    });
    expect(fetchLatest).toHaveBeenCalledTimes(1);
  });

  it.each([['[]'], ['{"checkedAt":"yesterday"}'], [`{"checkedAt":${10 * day}}`]])(
    'repairs a state file of %s',
    async contents => {
      writeFileSync(join(cacheDir, 'update-check.json'), contents);
      const fetchLatest = vi.fn(async () => '1.3.0');
      await run(day, fetchLatest);
      await run(day + 60_000, fetchLatest);
      expect(fetchLatest).toHaveBeenCalledTimes(1);
      expect(JSON.parse(readFileSync(join(cacheDir, 'update-check.json'), 'utf8'))).toMatchObject({
        checkedAt: day,
        latest: '1.3.0',
      });
    },
  );

  it('recovers from a corrupt state file', async () => {
    writeFileSync(join(cacheDir, 'update-check.json'), 'not json');
    const notify = await run(day, async () => '2.0.0');
    expect(notify).toHaveBeenCalled();
    expect(JSON.parse(readFileSync(join(cacheDir, 'update-check.json'), 'utf8')).latest).toBe(
      '2.0.0',
    );
  });
});
