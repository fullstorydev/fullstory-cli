import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseReplies, queryTerminal } from '../../src/banner/terminal-query.ts';

const ESC = '\x1b';
const BEL = '\x07';
const size = { columns: 120, rows: 30 };

function fakeIo() {
  const input = Object.assign(new EventEmitter(), {
    isTTY: true,
    isRaw: false,
    setRawMode: vi.fn(function (this: { isRaw: boolean }, mode: boolean) {
      this.isRaw = mode;
    }),
    resume: vi.fn(),
    pause: vi.fn(),
    unshift: vi.fn(),
  });
  const output = { write: vi.fn() };
  const io = { input, output, ...size } as unknown as Parameters<typeof queryTerminal>[0];
  return { input, output, io };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('parseReplies', () => {
  it('parses a full Terminal.app style reply', () => {
    const text = `${ESC}]11;rgb:213d/2743/33e7${BEL}${ESC}[4;705;1340t${ESC}[?1;2c`;
    const { info, done, rest } = parseReplies(text, size);
    expect(info.background).toEqual([33, 39, 52]);
    expect(info.cellAspect).toBeCloseTo(1340 / 120 / (705 / 30), 3);
    expect(done).toBe(true);
    expect(rest).toBe('');
  });

  it('reads foreground and ST terminators', () => {
    const { info } = parseReplies(`${ESC}]10;rgb:ffff/0000/8080${ESC}\\`, size);
    expect(info.foreground).toEqual([255, 0, 128]);
  });

  it('prefers the cell size reply over the window size reply', () => {
    const { info } = parseReplies(`${ESC}[4;705;1340t${ESC}[6;20;10t`, size);
    expect(info.cellAspect).toBe(0.5);
  });

  it('scales two digit channels', () => {
    const { info } = parseReplies(`${ESC}]11;rgb:21/27/33${BEL}`, size);
    expect(info.background).toEqual([33, 39, 51]);
  });

  it('ignores zero sizes', () => {
    const { info } = parseReplies(`${ESC}[6;0;0t${ESC}[4;0;10t`, size);
    expect(info.cellAspect).toBeUndefined();
  });

  it('keeps typed keys and drops an incomplete tail', () => {
    const { rest, done } = parseReplies(`ab${ESC}[?1;2cxy${ESC}]11;rgb:21`, size);
    expect(done).toBe(true);
    expect(rest).toBe('abxy');
  });

  it('drops replies it does not use, so a later prompt never reads them', () => {
    const { info, rest } = parseReplies(
      `${ESC}]11;rgba:2121/2727/3333/ffff${BEL}a${ESC}[8;24;80tb${ESC}]10;rgb:ff/ff/ff${ESC}\\c${ESC}`,
      size,
    );
    expect(rest).toBe('abc');
    expect(info.foreground).toEqual([255, 255, 255]);
  });

  it('drops a reply cut off between the ESC and the backslash that end it', () => {
    expect(parseReplies(`a${ESC}]11;rgb:1e1e/1e1e/1e1e${ESC}`, size).rest).toBe('a');
  });

  it('drops a cut-off reply that another reply follows', () => {
    const { info, rest } = parseReplies(`${ESC}]11;rgb:1e${ESC}]10;rgb:ff/ff/ff${BEL}b`, size);
    expect(rest).toBe('b');
    expect(info.foreground).toEqual([255, 255, 255]);
  });

  it('drops cut-off size and device replies that another reply follows', () => {
    const sized = parseReplies(`${ESC}[4;80${ESC}[6;16;8ta`, size);
    expect(sized.rest).toBe('a');
    expect(sized.info.cellAspect).toBe(0.5);
    const device = parseReplies(`${ESC}[?62;${ESC}]10;rgb:ff/ff/ff${BEL}b`, size);
    expect(device.rest).toBe('b');
    expect(device.info.foreground).toEqual([255, 255, 255]);
  });

  it('drops keys sent as ESC O and a letter, and Linux console function keys', () => {
    for (const key of ['P', 'Q', 'R', 'S', 'A', 'B', 'C', 'D', 'H', 'F', 'a', 'M', '2P']) {
      expect(parseReplies(`a${ESC}O${key}b`, size).rest).toBe('ab');
    }
    for (const key of ['A', 'B', 'C', 'D', 'E']) {
      expect(parseReplies(`a${ESC}[[${key}b`, size).rest).toBe('ab');
    }
  });

  it('drops Alt plus an escape-sequence key, sent with an extra ESC', () => {
    for (const key of ['[A', 'OA', 'OP', '[[A']) {
      expect(parseReplies(`a${ESC}${ESC}${key}b`, size).rest).toBe('ab');
    }
  });

  it('keeps an Alt key, which is ESC and a letter', () => {
    expect(parseReplies(`${ESC}x`, size).rest).toBe(`${ESC}x`);
  });
});

describe('queryTerminal', () => {
  it('skips non-terminals without writing', async () => {
    const { input, output, io } = fakeIo();
    input.isTTY = false;
    await expect(queryTerminal(io)).resolves.toEqual({});
    expect(output.write).not.toHaveBeenCalled();
    expect(input.setRawMode).not.toHaveBeenCalled();
  });

  it('writes the five queries once and parses split replies', async () => {
    const { input, output, io } = fakeIo();
    const pending = queryTerminal(io, 500);
    expect(output.write).toHaveBeenCalledTimes(1);
    expect(output.write).toHaveBeenCalledWith(
      `${ESC}]10;?${BEL}${ESC}]11;?${BEL}${ESC}[16t${ESC}[14t${ESC}[c`,
    );
    input.emit('data', Buffer.from(`${ESC}]11;rgb:21/27`));
    input.emit('data', Buffer.from(`/33${BEL}${ESC}[?1;`));
    input.emit('data', Buffer.from('2c'));
    await expect(pending).resolves.toEqual({ background: [33, 39, 51] });
    expect(input.unshift).not.toHaveBeenCalled();
    expect(input.listenerCount('data')).toBe(0);
    expect(input.setRawMode).toHaveBeenLastCalledWith(false);
    expect(input.pause).toHaveBeenCalled();
  });

  it('resolves {} quickly when the terminal never answers', async () => {
    const { input, io } = fakeIo();
    const started = Date.now();
    await expect(queryTerminal(io, 50)).resolves.toEqual({});
    expect(Date.now() - started).toBeLessThan(150);
    expect(input.setRawMode).toHaveBeenLastCalledWith(false);
    expect(input.listenerCount('data')).toBe(0);
  });

  it('ignores bytes that arrive after the timeout', async () => {
    const { input, output, io } = fakeIo();
    await queryTerminal(io, 20);
    expect(input.listenerCount('data')).toBe(0);
    output.write.mockClear();
    input.emit('data', Buffer.from(`${ESC}]11;rgb:21/27/33${BEL}`));
    expect(output.write).not.toHaveBeenCalled();
    expect(input.unshift).not.toHaveBeenCalled();
  });

  it('puts typed keys back on stdin', async () => {
    const { input, io } = fakeIo();
    const pending = queryTerminal(io, 500);
    input.emit('data', Buffer.from(`ab${ESC}[?1;2c`));
    await pending;
    expect(input.unshift).toHaveBeenCalledWith(Buffer.from('ab'));
  });

  it('puts split multi-byte keys back unchanged', async () => {
    const { input, io } = fakeIo();
    const pending = queryTerminal(io, 500);
    const key = Buffer.from('é');
    input.emit('data', key.subarray(0, 1));
    input.emit('data', Buffer.concat([key.subarray(1), Buffer.from(`${ESC}[?1;2c`)]));
    await pending;
    expect(input.unshift).toHaveBeenCalledWith(key);
  });

  it('finishes on end with what was parsed', async () => {
    const { input, io } = fakeIo();
    const pending = queryTerminal(io, 500);
    input.emit('data', Buffer.from(`${ESC}]11;rgb:21/27/33${BEL}`));
    input.emit('end');
    await expect(pending).resolves.toEqual({ background: [33, 39, 51] });
    expect(input.setRawMode).toHaveBeenLastCalledWith(false);
    expect(input.listenerCount('data')).toBe(0);
  });

  it('finishes on error with what was parsed', async () => {
    const { input, io } = fakeIo();
    const pending = queryTerminal(io, 500);
    input.emit('data', Buffer.from(`${ESC}]10;rgb:21/27/33${BEL}`));
    input.emit('error', new Error('EIO'));
    await expect(pending).resolves.toEqual({ foreground: [33, 39, 51] });
    expect(input.setRawMode).toHaveBeenLastCalledWith(false);
  });

  it('skips when setRawMode is missing', async () => {
    const { input, output, io } = fakeIo();
    (input as { setRawMode?: unknown }).setRawMode = undefined;
    await expect(queryTerminal(io)).resolves.toEqual({});
    expect(output.write).not.toHaveBeenCalled();
  });

  it('still unshifts when pause throws', async () => {
    const { input, io } = fakeIo();
    input.pause.mockImplementation(() => {
      throw new Error('EIO');
    });
    const pending = queryTerminal(io, 500);
    input.emit('data', Buffer.from(`ab${ESC}[?1;2c`));
    await pending;
    expect(input.unshift).toHaveBeenCalledWith(Buffer.from('ab'));
  });

  it('resolves within the default timeout when silent', async () => {
    const { io } = fakeIo();
    const started = Date.now();
    await expect(queryTerminal(io)).resolves.toEqual({});
    expect(Date.now() - started).toBeLessThan(400);
  });

  it('puts keys back on timeout too', async () => {
    const { input, io } = fakeIo();
    const pending = queryTerminal(io, 20);
    input.emit('data', Buffer.from('ab'));
    await pending;
    expect(input.unshift).toHaveBeenCalledWith(Buffer.from('ab'));
  });

  it('restores the previous raw mode', async () => {
    const { input, io } = fakeIo();
    input.isRaw = true;
    await queryTerminal(io, 20);
    expect(input.setRawMode).toHaveBeenLastCalledWith(true);
  });

  it('restores the terminal then raises SIGINT on Ctrl-C', async () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const { input, io } = fakeIo();
    const pending = queryTerminal(io, 500);
    input.emit('data', Buffer.from('\x03'));
    await expect(pending).resolves.toEqual({ interrupted: true });
    expect(input.setRawMode).toHaveBeenLastCalledWith(false);
    expect(input.unshift).not.toHaveBeenCalled();
    expect(kill).toHaveBeenCalledWith(process.pid, 'SIGINT');
    expect(input.setRawMode.mock.invocationCallOrder.at(-1)).toBeLessThan(
      kill.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('raises SIGQUIT on Ctrl-\\ and SIGTSTP on Ctrl-Z, without handing their bytes back', async () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const quit = fakeIo();
    const quitting = queryTerminal(quit.io, 500);
    quit.input.emit('data', Buffer.from('\x1c'));
    await expect(quitting).resolves.toEqual({ interrupted: true });
    expect(kill).toHaveBeenLastCalledWith(process.pid, 'SIGQUIT');
    expect(quit.input.unshift).not.toHaveBeenCalled();

    const pause = fakeIo();
    const pausing = queryTerminal(pause.io, 500);
    pause.input.emit('data', Buffer.from(`a\x1a${ESC}]10;rgb:ff/ff/ff${BEL}`));
    await expect(pausing).resolves.toEqual({ foreground: [255, 255, 255] });
    expect(pause.input.setRawMode).toHaveBeenLastCalledWith(false);
    expect(kill).toHaveBeenLastCalledWith(process.pid, 'SIGTSTP');
    expect(pause.input.unshift).toHaveBeenCalledWith(Buffer.from('a', 'latin1'));
    // Raw mode is off before the stop, so the shell gets a normal terminal back.
    expect(pause.input.setRawMode.mock.invocationCallOrder.at(-1)).toBeLessThan(
      kill.mock.invocationCallOrder.at(-1) ?? 0,
    );
    expect(quit.input.setRawMode.mock.invocationCallOrder.at(-1)).toBeLessThan(
      kill.mock.invocationCallOrder.at(-2) ?? 0,
    );
  });

  it('never throws and still restores when writing fails', async () => {
    const { input, output, io } = fakeIo();
    output.write.mockImplementation(() => {
      throw new Error('boom');
    });
    await expect(queryTerminal(io)).resolves.toEqual({});
    expect(input.setRawMode).toHaveBeenLastCalledWith(false);
    expect(input.listenerCount('data')).toBe(0);
  });
});
