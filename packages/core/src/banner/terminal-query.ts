import type { Rgb } from './render.ts';

export interface TerminalInfo {
  foreground?: Rgb;
  background?: Rgb;
  cellAspect?: number;
}

interface Size {
  columns: number;
  rows: number;
}

const ESC = '\x1b';
const BEL = '\x07';
const QUERIES = `${ESC}]10;?${BEL}${ESC}]11;?${BEL}${ESC}[16t${ESC}[14t${ESC}[c`;

// Built from strings so the escape bytes stay readable and lint-clean.
const OSC_COLOR = new RegExp(
  `${ESC}\\](10|11);rgb:([0-9a-f]{1,4})/([0-9a-f]{1,4})/([0-9a-f]{1,4})(?:${BEL}|${ESC}\\\\)`,
  'iy',
);
const CSI_SIZE = new RegExp(`${ESC}\\[([46]);(\\d+);(\\d+)t`, 'y');
const DEVICE_ATTRIBUTES = new RegExp(`${ESC}\\[\\?[\\d;]*c`, 'y');

// Floor, not round: the expected reference values (0x33e7 -> 51) truncate.
function scaleChannel(hex: string): number {
  return Math.floor((Number.parseInt(hex, 16) * 255) / (16 ** hex.length - 1));
}

function toRgb(red: string, green: string, blue: string): Rgb {
  return [scaleChannel(red), scaleChannel(green), scaleChannel(blue)];
}

function matchAt(pattern: RegExp, text: string, index: number): RegExpExecArray | null {
  pattern.lastIndex = index;
  return pattern.exec(text);
}

/** Pulls terminal replies out of raw input; everything else is returned as `rest`. */
export function parseReplies(
  text: string,
  size: Size,
): { info: TerminalInfo; done: boolean; rest: string } {
  const info: TerminalInfo = {};
  let done = false;
  let rest = '';
  let cellAspect: number | undefined;
  let windowAspect: number | undefined;

  let index = 0;
  while (index < text.length) {
    if (text[index] !== ESC) {
      rest += text[index];
      index += 1;
      continue;
    }
    const color = matchAt(OSC_COLOR, text, index);
    if (color) {
      const rgb = toRgb(color[2] as string, color[3] as string, color[4] as string);
      if (color[1] === '10') info.foreground = rgb;
      else info.background = rgb;
      index += color[0].length;
      continue;
    }
    const sized = matchAt(CSI_SIZE, text, index);
    if (sized) {
      const height = Number(sized[2]);
      const width = Number(sized[3]);
      if (height > 0 && width > 0) {
        if (sized[1] === '6') cellAspect = width / height;
        else if (size.columns > 0 && size.rows > 0) {
          windowAspect = width / size.columns / (height / size.rows);
        }
      }
      index += sized[0].length;
      continue;
    }
    const attributes = matchAt(DEVICE_ATTRIBUTES, text, index);
    if (attributes) {
      done = true;
      index += attributes[0].length;
      continue;
    }
    rest += text[index];
    index += 1;
  }

  const aspect = cellAspect ?? windowAspect;
  if (aspect !== undefined && Number.isFinite(aspect) && aspect > 0) info.cellAspect = aspect;
  return { info, done, rest };
}

/**
 * Asks the terminal for its colors and cell size. Never throws or hangs: it
 * gives up after `timeoutMs`, restores the terminal, and hands back any keys
 * the person typed meanwhile.
 */
export function queryTerminal(
  io: { input: NodeJS.ReadStream; output: NodeJS.WriteStream; columns: number; rows: number },
  timeoutMs = 100,
): Promise<TerminalInfo> {
  const { input, output } = io;
  if (!input.isTTY || typeof input.setRawMode !== 'function') return Promise.resolve({});

  return new Promise(resolve => {
    const wasRaw = input.isRaw;
    let buffer = '';
    let finished = false;
    let timer: NodeJS.Timeout | undefined;

    const finish = (info: TerminalInfo, rest: string, interrupted = false): void => {
      if (finished) return;
      finished = true;
      input.removeListener('data', onData);
      input.removeListener('end', onEnd);
      input.removeListener('error', onError);
      if (timer) clearTimeout(timer);
      try {
        input.setRawMode(wasRaw);
        input.pause();
        if (rest) input.unshift(rest);
      } catch {
        // Nothing more to restore.
      }
      resolve(info);
      if (interrupted) process.kill(process.pid, 'SIGINT');
    };

    const settle = (): void => {
      const parsed = parseReplies(buffer, io);
      finish(parsed.info, parsed.rest);
    };

    function onData(chunk: Buffer | string): void {
      try {
        const text = String(chunk);
        if (text.includes('\x03')) {
          finish({}, '', true);
          return;
        }
        buffer += text;
        if (parseReplies(buffer, io).done) settle();
      } catch {
        finish({}, '');
      }
    }
    function onEnd(): void {
      settle();
    }
    function onError(): void {
      settle();
    }

    try {
      input.setRawMode(true);
      input.on('data', onData);
      input.on('end', onEnd);
      input.on('error', onError);
      input.resume();
      timer = setTimeout(settle, timeoutMs);
      output.write(QUERIES);
    } catch {
      finish({}, '');
    }
  });
}
