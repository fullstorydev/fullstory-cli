import type { Rgb } from './render.ts';

export interface TerminalInfo {
  foreground?: Rgb;
  background?: Rgb;
  cellAspect?: number;
  /** The person pressed Ctrl-C or Ctrl-\ while we waited, and the process is ending. */
  interrupted?: true;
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
// Any other reply, or one cut off by the timeout: dropped, so a later prompt never reads it.
const OTHER_OSC = new RegExp(
  `${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\|${ESC}?$|(?=${ESC}))`,
  'y',
);
const OTHER_CSI = new RegExp(`${ESC}\\[[0-?]*[ -/]*(?:[@-~]|$|(?=${ESC}))`, 'y');
// Keys sent as ESC O, optional digits, and a letter (F1 to F4, Home, End, keypad and arrows in
// application mode), and the Linux console's F1 to F5 (ESC [ [ and a letter): dropped like the
// other escape-sequence keys.
const SS3_KEY = new RegExp(`${ESC}O[0-9;]*[A-Za-z]`, 'y');
const LINUX_FKEY = new RegExp(`${ESC}\\[\\[[A-E]`, 'y');

function scaleChannel(hex: string): number {
  return Math.round((Number.parseInt(hex, 16) * 255) / (16 ** hex.length - 1));
}

function toRgb(red: string, green: string, blue: string): Rgb {
  return [scaleChannel(red), scaleChannel(green), scaleChannel(blue)];
}

function matchAt(pattern: RegExp, text: string, index: number): RegExpExecArray | null {
  pattern.lastIndex = index;
  return pattern.exec(text);
}

/**
 * Pulls terminal replies out of raw input. Other escape sequences and cut-off replies are dropped;
 * everything else, such as keys typed meanwhile, is returned as `rest`.
 */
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
    const other =
      matchAt(OTHER_OSC, text, index) ??
      matchAt(LINUX_FKEY, text, index) ??
      matchAt(OTHER_CSI, text, index) ??
      matchAt(SS3_KEY, text, index);
    if (other) {
      index += other[0].length;
      continue;
    }
    // A lone ESC at the end is the start of a reply that never finished. An ESC before another
    // ESC is the Alt (Meta) prefix of a key sent as an escape sequence, dropped with it.
    if (index < text.length - 1 && text[index + 1] !== ESC) rest += text[index];
    index += 1;
  }

  const aspect = cellAspect ?? windowAspect;
  if (aspect !== undefined && Number.isFinite(aspect) && aspect > 0) info.cellAspect = aspect;
  return { info, done, rest };
}

/**
 * Asks the terminal for its colors and cell size. Never throws or hangs: it
 * gives up after `timeoutMs` and restores the terminal. Ctrl-C, Ctrl-\ and
 * Ctrl-Z raise their signals, after the terminal is restored.
 *
 * Other keys typed before or during the wait go back to stdin's stream, except
 * keys sent as escape sequences, which are dropped. Alt+] looks like the start
 * of a reply, so it also drops the keys after it, up to the terminal's reply.
 * Only a command that reads stdin gets the kept keys; the kernel's input buffer
 * can't take them back, so they never reach the shell.
 *
 * The wait ends as soon as the device attributes reply arrives, since every
 * terminal that answers the other queries answers that one last. The timeout
 * only matters for terminals that stay silent; 250 ms keeps a slow reply from
 * landing after raw mode is restored, while a silent terminal costs little.
 */
export function queryTerminal(
  io: { input: NodeJS.ReadStream; output: NodeJS.WriteStream; columns: number; rows: number },
  timeoutMs = 250,
): Promise<TerminalInfo> {
  const { input, output } = io;
  if (!input.isTTY || typeof input.setRawMode !== 'function') return Promise.resolve({});

  return new Promise(resolve => {
    const wasRaw = input.isRaw;
    // Latin1 keeps one char per byte, so what we put back is byte-identical.
    let buffer = '';
    let finished = false;
    let timer: NodeJS.Timeout | undefined;

    // Each restore step runs on its own so one failure skips none of the others.
    const attempt = (step: () => void): void => {
      try {
        step();
      } catch {
        // Best effort: nothing else can be done for this step.
      }
    };

    const finish = (info: TerminalInfo, rest: string, signal?: NodeJS.Signals): void => {
      if (finished) return;
      finished = true;
      attempt(() => input.removeListener('data', onData));
      attempt(() => input.removeListener('end', onEnd));
      attempt(() => input.removeListener('error', onError));
      if (timer) clearTimeout(timer);
      attempt(() => input.setRawMode(wasRaw));
      attempt(() => input.pause());
      // Only a command that reads stdin sees these; otherwise they are lost at exit.
      if (rest) attempt(() => input.unshift(Buffer.from(rest, 'latin1')));
      resolve(info);
      if (signal) attempt(() => process.kill(process.pid, signal));
    };

    const settle = (): void => {
      try {
        const parsed = parseReplies(buffer, io);
        finish(parsed.info, parsed.rest);
      } catch {
        finish({}, '');
      }
    };

    function onData(chunk: Buffer | string): void {
      try {
        const text = (typeof chunk === 'string' ? Buffer.from(chunk) : chunk).toString('latin1');
        // Raw mode turns off the signal keys, so raise their signals by hand once the terminal is back.
        if (text.includes('\x03')) {
          finish({ interrupted: true }, '', 'SIGINT');
          return;
        }
        if (text.includes('\x1c')) {
          finish({ interrupted: true }, '', 'SIGQUIT');
          return;
        }
        if (text.includes('\x1a')) {
          buffer += text.replaceAll('\x1a', '');
          const parsed = parseReplies(buffer, io);
          finish(parsed.info, parsed.rest, 'SIGTSTP');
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
