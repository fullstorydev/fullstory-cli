import { describe, expect, it, vi } from 'vitest';
import { colorMode, printBanner, shouldShowBanner } from '../../src/banner/index.ts';
import { smallShapes } from '../../src/banner/shapes.ts';
import { nearestShape } from '../../src/banner/shapes-lookup.ts';
import { resolveOutputMode } from '../../src/output.ts';

const person = { stdinIsTTY: true, stdoutIsTTY: true };

function gate(
  overrides: {
    env?: Record<string, string>;
    terminal?: Partial<typeof person>;
    json?: boolean;
    stderrIsTTY?: boolean;
    argv?: string[];
  } = {},
) {
  const env = overrides.env ?? {};
  const terminal = { ...person, ...overrides.terminal };
  return shouldShowBanner({
    env,
    mode: resolveOutputMode(env, terminal, overrides.json ?? false),
    terminal,
    stderrIsTTY: overrides.stderrIsTTY ?? true,
    argv: overrides.argv ?? [],
  });
}

describe('shouldShowBanner', () => {
  it('shows for a person at a terminal', () => {
    expect(gate()).toBe(true);
  });

  it.each([
    ['--json mode', { json: true }],
    ['an agent', { env: { CLAUDECODE: '1' } }],
    ['CI', { env: { CI: '1' } }],
    ['stdout not a TTY', { terminal: { stdoutIsTTY: false } }],
    ['stdin not a TTY', { terminal: { stdinIsTTY: false } }],
    ['stderr not a TTY', { stderrIsTTY: false }],
    ['--no-banner', { argv: ['auth', '--no-banner'] }],
    ['FULLSTORY_NO_BANNER=1', { env: { FULLSTORY_NO_BANNER: '1' } }],
    ['FULLSTORY_NO_BANNER=any text', { env: { FULLSTORY_NO_BANNER: 'any text' } }],
  ])('hides for %s', (_name, overrides) => {
    expect(gate(overrides)).toBe(false);
  });

  it.each(['0', 'false', 'no', '', '  '])('stays on with FULLSTORY_NO_BANNER=%j', value => {
    expect(gate({ env: { FULLSTORY_NO_BANNER: value } })).toBe(true);
  });
});

function streamWith(depth: number) {
  return { isTTY: true, getColorDepth: () => depth } as unknown as NodeJS.WriteStream;
}

describe('colorMode', () => {
  it.each([
    [24, 'truecolor'],
    [8, 'ansi256'],
    [4, 'ansi16'],
    [1, 'none'],
  ])('depth %i gives %s', (depth, mode) => {
    expect(colorMode(streamWith(depth), {})).toBe(mode);
  });

  it('turns off for NO_COLOR', () => {
    expect(colorMode(streamWith(24), { NO_COLOR: '1' })).toBe('none');
  });

  it.each(['truecolor', '24bit', ' TrueColor '])(
    'trusts COLORTERM=%s over a lower reported depth',
    value => {
      expect(colorMode(streamWith(8), { COLORTERM: value })).toBe('truecolor');
    },
  );

  it('keeps NO_COLOR above COLORTERM', () => {
    expect(colorMode(streamWith(24), { NO_COLOR: '1', COLORTERM: 'truecolor' })).toBe('none');
  });

  it('turns off for FORCE_COLOR=0 even with COLORTERM', () => {
    expect(colorMode(streamWith(24), { FORCE_COLOR: '0', COLORTERM: 'truecolor' })).toBe('none');
  });

  it('turns off for TERM=dumb even with COLORTERM', () => {
    expect(colorMode(streamWith(24), { TERM: 'dumb', COLORTERM: 'truecolor' })).toBe('none');
  });

  it('ignores an empty NO_COLOR', () => {
    expect(colorMode(streamWith(24), { NO_COLOR: '' })).toBe('truecolor');
  });
});

function fakeStderr(columns: number | undefined, depth = 1) {
  const writes: string[] = [];
  const stream = {
    columns,
    rows: 24,
    isTTY: true,
    getColorDepth: () => depth,
    write: (chunk: string) => {
      writes.push(chunk);
      return true;
    },
  } as unknown as NodeJS.WriteStream;
  return { stream, writes };
}

const noReply = async () => ({ cellAspect: 0.475 });
const utf8 = { LANG: 'en_US.UTF-8' };
const strip = (text: string) =>
  text.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g'), '');

describe('printBanner', () => {
  it('writes the one-line header on a narrow terminal', async () => {
    const { stream, writes } = fakeStderr(60);
    await printBanner({
      version: 'v1.4.0',
      env: { ...utf8, TERM: 'xterm' },
      stderr: stream,
      query: noReply,
    });
    expect(writes).toHaveLength(1);
    expect(writes[0]).toBe('Fullstory CLI v1.4.0\n\n');
  });

  it('skips the terminal query when no banner can fit', async () => {
    const { stream, writes } = fakeStderr(40);
    let asked = false;
    await printBanner({
      version: 'v1.4.0',
      env: { ...utf8, TERM: 'xterm' },
      stderr: stream,
      query: async () => {
        asked = true;
        return {};
      },
    });
    expect(asked).toBe(false);
    expect(writes).toEqual(['Fullstory CLI v1.4.0\n\n']);
  });

  it('writes the header without asking the terminal when the locale is not UTF-8', async () => {
    for (const env of [
      { TERM: 'xterm' },
      { TERM: 'xterm', LANG: 'C' },
      { TERM: 'linux', LC_ALL: 'C' },
    ]) {
      const { stream, writes } = fakeStderr(200);
      let asked = false;
      await printBanner({
        version: 'v1.4.0',
        env,
        stderr: stream,
        query: async () => {
          asked = true;
          return {};
        },
      });
      expect(asked).toBe(false);
      expect(writes).toEqual(['Fullstory CLI v1.4.0\n\n']);
    }
  });

  it('draws the banner on the Linux console with a UTF-8 locale', async () => {
    const { stream, writes } = fakeStderr(200);
    await printBanner({
      version: 'v1.4.0',
      env: { TERM: 'linux', LANG: 'en_US.UTF-8' },
      stderr: stream,
      query: noReply,
    });
    expect(writes[0]).toMatch(/[▀▄█]/);
  });

  it('writes nothing when no banner fits and the header is off', async () => {
    for (const columns of [40, 60]) {
      const { stream, writes } = fakeStderr(columns);
      await printBanner({
        version: 'v1.4.0',
        header: false,
        env: { ...utf8, TERM: 'xterm' },
        stderr: stream,
        query: noReply,
      });
      expect(writes).toEqual([]);
    }
  });

  it('writes the one-line header when the width is unknown', async () => {
    const { stream, writes } = fakeStderr(undefined);
    await printBanner({
      version: 'v1.4.0',
      env: { ...utf8, TERM: 'xterm' },
      stderr: stream,
      query: noReply,
    });
    expect(writes).toEqual(['Fullstory CLI v1.4.0\n\n']);
  });

  it('colors the header lime when color is on', async () => {
    const { stream, writes } = fakeStderr(undefined, 24);
    await printBanner({
      version: 'v1.4.0',
      env: { ...utf8, TERM: 'xterm' },
      stderr: stream,
      query: noReply,
    });
    expect(strip(writes[0] ?? '')).toBe('Fullstory CLI v1.4.0\n\n');
    expect(writes[0]).toContain('\u001b[38;2;162;222;140m');
  });

  it('writes 8 banner lines and a blank line on a wide terminal', async () => {
    const { stream, writes } = fakeStderr(200);
    await printBanner({
      version: 'v1.4.0',
      env: { ...utf8, TERM: 'xterm' },
      stderr: stream,
      query: noReply,
    });
    expect(writes).toHaveLength(1);
    const lines = (writes[0] ?? '').split('\n');
    expect(lines).toHaveLength(10);
    expect(lines.slice(8)).toEqual(['', '']);
    expect(strip(writes[0] ?? '')).toContain('v1.4.0');
  });

  it('prefixes a bare version with v in the banner but not in the header', async () => {
    const wide = fakeStderr(200);
    await printBanner({
      version: '1.4.0',
      env: { ...utf8, TERM: 'xterm' },
      stderr: wide.stream,
      query: noReply,
    });
    expect(strip(wide.writes[0] ?? '')).toContain('v1.4.0');
    expect(strip(wide.writes[0] ?? '')).not.toContain('vv1.4.0');
    const narrow = fakeStderr(60);
    await printBanner({
      version: '1.4.0',
      env: { ...utf8, TERM: 'xterm' },
      stderr: narrow.stream,
      query: noReply,
    });
    expect(narrow.writes).toEqual(['Fullstory CLI 1.4.0\n\n']);
  });

  it.each([
    [[150, 150, 150], false],
    [[255, 255, 255], true],
    [[33, 39, 52], false],
    [[240, 240, 240], true],
  ] as const)('reads background %j as light=%s', async (background, light) => {
    const { stream, writes } = fakeStderr(200, 24);
    const render = async (info: { background: [number, number, number] }) => {
      writes.length = 0;
      await printBanner({
        version: 'v1.4.0',
        env: { ...utf8, TERM: 'xterm' },
        stderr: stream,
        query: async () => ({ ...info, cellAspect: 0.475 }),
      });
      return writes[0];
    };
    const actual = await render({ background: [...background] as [number, number, number] });
    // Light backgrounds draw the mark in dark green, dark ones in lime.
    const lime = '162;222;140';
    expect(actual?.includes(lime)).toBe(!light);
  });

  it('draws the mark in the dark logo color on a light background', async () => {
    const { stream, writes } = fakeStderr(200, 24);
    await printBanner({
      version: 'v1.4.0',
      env: { ...utf8, TERM: 'xterm' },
      stderr: stream,
      query: async () => ({ background: [255, 255, 255], cellAspect: 0.475 }),
    });
    expect(writes[0]).toContain('19;80;80');
    expect(writes[0]).not.toContain('162;222;140');
  });

  it('skips the query over SSH', async () => {
    const { stream } = fakeStderr(200);
    let asked = false;
    await printBanner({
      version: 'v1.4.0',
      env: { ...utf8, TERM: 'xterm', SSH_TTY: '/dev/pts/1' },
      stderr: stream,
      query: async () => {
        asked = true;
        return {};
      },
    });
    expect(asked).toBe(false);
  });

  it.each([{ ...utf8, TERM: 'dumb' }, utf8])('skips the query for env %j', async env => {
    const { stream } = fakeStderr(200);
    let asked = false;
    await printBanner({
      version: 'v1.4.0',
      env,
      stderr: stream,
      query: async () => {
        asked = true;
        return {};
      },
    });
    expect(asked).toBe(false);
  });

  it('writes nothing when Ctrl-C interrupted the query, and holds the command back', async () => {
    vi.useFakeTimers();
    try {
      const { stream, writes } = fakeStderr(200);
      let returned = false;
      const done = printBanner({
        version: 'v1.4.0',
        env: { ...utf8, TERM: 'xterm' },
        stderr: stream,
        query: async () => ({ interrupted: true }),
      }).then(() => {
        returned = true;
      });
      await vi.advanceTimersByTimeAsync(900);
      expect(returned).toBe(false);
      await vi.advanceTimersByTimeAsync(100);
      await done;
      expect(writes).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  const bannerAt = async (columns: number, aspect: number) => {
    const { stream, writes } = fakeStderr(columns);
    await printBanner({
      version: 'v1.4.0',
      env: { ...utf8, TERM: 'xterm' },
      stderr: stream,
      query: async () => ({ cellAspect: aspect }),
    });
    return strip(writes[0] ?? '').split('\n');
  };
  const widest = (lines: string[]) => Math.max(...lines.map(line => line.length));

  it('steps down to the largest banner that fits', async () => {
    const full = nearestShape(0.475);
    const small = nearestShape(0.475, smallShapes);
    const fullLogo = full.markCols + 2 + full.wordCols;
    const smallLogo = small.markCols + 2 + small.wordCols;

    const fullTagged = await bannerAt(fullLogo + 9, 0.475);
    expect(fullTagged).toHaveLength(10);
    expect(fullTagged[5]).toContain('v1.4.0');

    const fullAlone = await bannerAt(fullLogo, 0.475);
    expect(fullAlone).toHaveLength(10);
    expect(fullAlone.join('\n')).not.toContain('1.4.0');
    expect(widest(fullAlone)).toBeLessThanOrEqual(fullLogo);

    // Terminal.app's default window: 80 columns at aspect 0.475.
    const smallTagged = await bannerAt(80, 0.475);
    expect(smallTagged).toHaveLength(8);
    expect(smallTagged[3]).toContain('v1.4.0');
    expect(widest(smallTagged)).toBeLessThanOrEqual(80);

    const smallAlone = await bannerAt(smallLogo, 0.475);
    expect(smallAlone).toHaveLength(8);
    expect(smallAlone.join('\n')).not.toContain('1.4.0');

    expect(await bannerAt(smallLogo - 1, 0.475)).toEqual(['Fullstory CLI v1.4.0', '', '']);
  });

  it('never throws', async () => {
    const { stream, writes } = fakeStderr(200);
    await expect(
      printBanner({
        version: 'v1.4.0',
        env: { ...utf8, TERM: 'xterm' },
        stderr: stream,
        query: async () => {
          throw new Error('boom');
        },
      }),
    ).resolves.toBeUndefined();
    expect(writes).toEqual([]);
  });
});
