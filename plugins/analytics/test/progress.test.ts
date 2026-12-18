import type { OutputMode, Terminal } from '@fullstory/cli-core';
import { ux } from '@oclif/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { withProgress } from '../src/progress.ts';

const textMode: OutputMode = { format: 'text', agent: undefined, ci: false };
const tty: Terminal = { stdinIsTTY: true, stdoutIsTTY: true };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('withProgress', () => {
  it('shows the line on stderr for a person at a terminal, and stops it after', async () => {
    const start = vi.spyOn(ux.action, 'start').mockImplementation(() => undefined);
    const stop = vi.spyOn(ux.action, 'stop').mockImplementation(() => undefined);
    await expect(withProgress(textMode, tty, 'Building', async () => 7)).resolves.toBe(7);
    expect(start).toHaveBeenCalledWith('Building', undefined, { stdout: false });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledWith('done');
  });

  it('stops the line with ! when the work fails, not done', async () => {
    vi.spyOn(ux.action, 'start').mockImplementation(() => undefined);
    const stop = vi.spyOn(ux.action, 'stop').mockImplementation(() => undefined);
    await expect(
      withProgress(textMode, tty, 'Building', async () => {
        throw new Error('no');
      }),
    ).rejects.toThrow('no');
    expect(stop).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledWith('!');
  });

  it.each<[string, OutputMode, Terminal]>([
    ['JSON output', { ...textMode, format: 'json' }, tty],
    ['a pipe', textMode, { stdinIsTTY: true, stdoutIsTTY: false }],
    ['an agent', { ...textMode, agent: 'claude' }, tty],
  ])('shows nothing for %s', async (_name, mode, terminal) => {
    const start = vi.spyOn(ux.action, 'start').mockImplementation(() => undefined);
    const stop = vi.spyOn(ux.action, 'stop').mockImplementation(() => undefined);
    await withProgress(mode, terminal, 'Building', async () => 1);
    expect(start).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
  });
});
