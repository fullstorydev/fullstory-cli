import stringWidth from 'string-width';

/** Brand colors, as hex. `style.accent` and `style.code` paint with them. */
export const palette = {
  lime: '#a2de8c',
  logoCircle: '#135050',
  evergreen: '#0e3c3c',
  teal: '#6eb9a5',
  seafoam: '#76e2d0',
} as const;

type Env = Readonly<Record<string, string | undefined>>;

/** 0 no color, 1 the 16 basic colors, 2 the 256-color palette, 3 24-bit color. */
export type ColorLevel = 0 | 1 | 2 | 3;

/**
 * How much color a stream takes. Decided on each call, after launch has applied `--no-color`.
 * A pipe gets none unless FORCE_COLOR asks, whatever CI or COLORTERM say.
 */
export function colorLevel(
  stream: { isTTY?: boolean; getColorDepth?: () => number },
  env: Env,
): ColorLevel {
  if (env.NO_COLOR) return 0;
  const force = env.FORCE_COLOR;
  if (force !== undefined) {
    if (force === '2' || force === '3') return Number(force) as ColorLevel;
    return force === '0' || force === 'false' ? 0 : 1;
  }
  if (!stream.isTTY || env.TERM === 'dumb') return 0;
  // Some terminals draw 24-bit color but report less to Node's depth check.
  const colorTerm = env.COLORTERM?.trim().toLowerCase();
  if (colorTerm === 'truecolor' || colorTerm === '24bit') return 3;
  const depth = stream.getColorDepth?.() ?? 1;
  if (depth >= 24) return 3;
  if (depth >= 8) return 2;
  return depth >= 4 ? 1 : 0;
}

const CUBE_LEVELS = [0, 95, 135, 175, 215, 255];

/** Nearest color in the xterm 256-color palette, from the 6x6x6 cube or the gray ramp. */
export function nearestXterm(red: number, green: number, blue: number): number {
  const nearestLevel = (channel: number) => {
    let best = 0;
    for (let i = 1; i < CUBE_LEVELS.length; i++) {
      if (Math.abs((CUBE_LEVELS[i] ?? 0) - channel) < Math.abs((CUBE_LEVELS[best] ?? 0) - channel))
        best = i;
    }
    return best;
  };
  const cube = [nearestLevel(red), nearestLevel(green), nearestLevel(blue)];
  const cubeColor = cube.map(i => CUBE_LEVELS[i] ?? 0);
  const grayStep = Math.min(23, Math.max(0, Math.round(((red + green + blue) / 3 - 8) / 10)));
  const grayLevel = 8 + 10 * grayStep;
  const distance = (to: number[]) =>
    (red - (to[0] ?? 0)) ** 2 + (green - (to[1] ?? 0)) ** 2 + (blue - (to[2] ?? 0)) ** 2;
  return distance([grayLevel, grayLevel, grayLevel]) < distance(cubeColor)
    ? 232 + grayStep
    : 16 + 36 * (cube[0] ?? 0) + 6 * (cube[1] ?? 0) + (cube[2] ?? 0);
}

type Codes = (level: ColorLevel) => [open: string, close: string];

// biome-ignore lint/suspicious/noControlCharactersInRegex: matching an escape sequence is the point.
const colorCodes = /\u001b\[([0-9;:]*)m/g;

// True when the SGR parameters reset, or hold the close code. The values after 38, 48 and 58
// (a palette index or an RGB color) are colors, not codes, so they are skipped.
function endsStyle(params: string, close: string): boolean {
  const fields = params.split(';');
  for (let i = 0; i < fields.length; i++) {
    // The colon form keeps a whole color in one field, so only its first part is a code.
    const code = (fields[i] ?? '').split(':')[0];
    if (code === '38' || code === '48' || code === '58') {
      if (!fields[i]?.includes(':')) i += fields[i + 1] === '5' ? 2 : fields[i + 1] === '2' ? 4 : 0;
      continue;
    }
    if (code === '' || code === '0' || code === close) return true;
  }
  return false;
}

function painter(codes: Codes): (text: string) => string {
  return text => {
    const level = colorLevel(process.stdout, process.env);
    if (!text || level === 0) return text;
    const [open, close] = codes(level);
    // An inner close or reset, alone or among other codes, also ends this style: open it again.
    const body = text.replace(colorCodes, (match, params: string) =>
      endsStyle(params, close) ? `${match}\u001b[${open}m` : match,
    );
    return `\u001b[${open}m${body}\u001b[${close}m`;
  };
}

// A brand color in 24-bit, else its nearest 256-color index, else a basic color close to it.
function hexColor(hex: string, basic: string): Codes {
  const value = Number.parseInt(hex.slice(1), 16);
  const [red, green, blue] = [(value >> 16) & 255, (value >> 8) & 255, value & 255];
  return level => {
    if (level === 3) return [`38;2;${red};${green};${blue}`, '39'];
    if (level === 2) return [`38;5;${nearestXterm(red, green, blue)}`, '39'];
    return [basic, '39'];
  };
}

/** Text painters for stdout. They return the text unchanged when color is off, or when stdout is not a terminal and FORCE_COLOR is unset. */
export const style = {
  heading: painter(() => ['1', '22']),
  dim: painter(() => ['2', '22']),
  accent: painter(hexColor(palette.lime, '92')),
  success: painter(() => ['32', '39']),
  warning: painter(() => ['33', '39']),
  error: painter(() => ['31', '39']),
  code: painter(hexColor(palette.teal, '36')),
};

/** True where Unicode symbols would show as boxes: the Linux console, or a non-UTF-8 locale. */
export function asciiOnly(env: Readonly<Record<string, string | undefined>>): boolean {
  // Windows terminals draw these symbols fine whatever the locale variables say.
  if (process.platform === 'win32') return false;
  if (env.TERM === 'linux') return true;
  // Like POSIX, the first non-empty locale variable decides. None set means the C locale.
  const locale = [env.LC_ALL, env.LC_CTYPE, env.LANG].find(value => value);
  return !/utf-?8/i.test(locale ?? '');
}

const ascii = asciiOnly(process.env);

export const symbols = {
  success: ascii ? 'v' : '✔',
  warning: ascii ? '!' : '⚠',
  error: ascii ? 'x' : '✖',
  info: ascii ? 'i' : 'ℹ',
  arrow: ascii ? '>' : '→',
  bullet: ascii ? '*' : '•',
} as const;

// Escape sequences: CSI (colors in any form, cursor moves), OSC (titles, links), and the short kind.
const escapeSequence =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching an escape sequence is the point.
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
// Controls, format characters and combining marks take no column of their own, nor do the
// vowel and final consonant jamo of a Korean syllable written in parts.
const zeroWidth =
  /^[\p{Cc}\p{Cf}\p{Mn}\p{Me}\p{Default_Ignorable_Code_Point}\u1160-\u11ff\ud7b0-\ud7ff]+$/u;
// Wide scripts newer than string-width's table: Tangut, Khitan, Nushu and the Kana supplements.
const newerWide =
  /^[\u{16fe0}-\u{16fe4}\u{16ff0}-\u{16ff1}\u{17000}-\u{18cd5}\u{18d00}-\u{18d08}\u{1aff0}-\u{1b2fb}]$/u;
// Emoji drawn as pictures take two columns, joined sequences and flags included.
const emojiPresentation = /\p{Emoji_Presentation}|\uFE0F/u;
// Format and filler characters that terminals still draw.
const drawnWidth: Readonly<Record<string, number>> = {
  '\u00ad': 1,
  '\u115f': 2,
  '\u3164': 2,
  '\uffa0': 1,
};
const drawnFormat = /[\u00ad\u115f\u3164\uffa0]/;
const graphemes = new Intl.Segmenter();

/** Columns the text takes on screen: escape codes and invisible characters count 0, wide characters and emoji 2. */
export function displayWidth(text: string): number {
  let width = 0;
  for (const { segment } of graphemes.segment(text.replace(escapeSequence, ''))) {
    if (zeroWidth.test(segment) && !drawnFormat.test(segment)) continue;
    if (emojiPresentation.test(segment)) {
      width += 2;
      continue;
    }
    // Combining marks add nothing; spacing vowel signs add their own column.
    for (const character of segment) {
      const drawn = drawnWidth[character];
      if (drawn !== undefined) {
        width += drawn;
        continue;
      }
      if (zeroWidth.test(character)) continue;
      width += newerWide.test(character) ? 2 : stringWidth(character);
    }
  }
  return width;
}
