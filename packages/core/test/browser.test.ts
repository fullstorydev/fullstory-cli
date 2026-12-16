import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ spawn }));

const { openBrowser } = await import('../src/auth/browser.ts');

afterEach(() => {
  spawn.mockReset();
});

describe('openBrowser', () => {
  const url = 'http://127.0.0.1:1234/authorize?a=1&b=2';

  it.each([
    ['darwin', 'open', [url]],
    ['win32', 'rundll32', ['url.dll,FileProtocolHandler', url]],
    ['linux', 'xdg-open', [url]],
  ] as const)('on %s runs %s with the URL as one argument', (platform, command, args) => {
    const child = { on: vi.fn(), unref: vi.fn() };
    spawn.mockReturnValue(child);
    openBrowser(url, platform);
    expect(spawn).toHaveBeenCalledWith(command, args, { stdio: 'ignore', detached: true });
    expect(child.unref).toHaveBeenCalled();
  });

  it('ignores an opener that is missing, which reports it later as an error event', () => {
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
    spawn.mockReturnValue(child);
    openBrowser(url, 'linux');
    // An error event with no listener would crash the process.
    expect(() => child.emit('error', new Error('spawn xdg-open ENOENT'))).not.toThrow();
  });

  it('ignores a command that fails to start', () => {
    spawn.mockImplementation(() => {
      throw new Error('ENOENT');
    });
    expect(() => openBrowser(url, 'linux')).not.toThrow();
  });
});
