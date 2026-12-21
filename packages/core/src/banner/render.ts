import { palette } from '../style.ts';
import { type BannerShape, inkAt } from './shapes-lookup.ts';

export type Rgb = [number, number, number];
export type ColorMode = 'truecolor' | 'ansi256' | 'ansi16' | 'none';

export interface BannerColors {
  background?: Rgb;
  foreground?: Rgb;
  /** The terminal background is light. */
  light: boolean;
}

const ROWS = 16;
const GAP = 2;
const VERSION_GAP = 3;
const RESET = '\u001b[0m';
const CUBE_LEVELS = [0, 95, 135, 175, 215, 255];

export function bannerWidth(shape: BannerShape, version: string): number {
  return shape.markCols + GAP + shape.wordCols + VERSION_GAP + version.length;
}

function hexToRgb(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function blend(from: Rgb, to: Rgb, amount: number): Rgb {
  return [0, 1, 2].map(i =>
    Math.round((from[i] ?? 0) + ((to[i] ?? 0) - (from[i] ?? 0)) * amount),
  ) as Rgb;
}

function distance(a: Rgb, b: Rgb): number {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
}

// Nearest xterm-256 color, from the 6x6x6 cube or the gray ramp.
function nearestXterm(color: Rgb): number {
  const cubeIndex = color.map(channel => {
    let best = 0;
    for (let i = 1; i < CUBE_LEVELS.length; i++) {
      if (Math.abs((CUBE_LEVELS[i] ?? 0) - channel) < Math.abs((CUBE_LEVELS[best] ?? 0) - channel))
        best = i;
    }
    return best;
  }) as Rgb;
  const cubeColor = cubeIndex.map(i => CUBE_LEVELS[i] ?? 0) as Rgb;
  const cube = 16 + 36 * cubeIndex[0] + 6 * cubeIndex[1] + cubeIndex[2];

  const average = (color[0] + color[1] + color[2]) / 3;
  const grayStep = Math.min(23, Math.max(0, Math.round((average - 8) / 10)));
  const grayLevel = 8 + 10 * grayStep;
  const gray = 232 + grayStep;
  return distance(color, [grayLevel, grayLevel, grayLevel]) < distance(color, cubeColor)
    ? gray
    : cube;
}

const fgTruecolor = (color: Rgb) => `38;2;${color.join(';')}`;
const bgTruecolor = (color: Rgb) => `48;2;${color.join(';')}`;

export function renderBanner(
  shape: BannerShape,
  colors: BannerColors,
  mode: ColorMode,
  version: string,
): string[] {
  const gridWidth = shape.markCols + GAP + shape.wordCols;
  const markColor = hexToRgb(colors.light ? palette.logoCircle : palette.lime);
  const wordColor = colors.foreground ?? hexToRgb(colors.light ? '#1d1f20' : '#e6e6e6');
  const isMark = (col: number) => col < shape.markCols;

  // Pixel color after blending into the background; null means empty.
  const halfBlockPixel = (row: number, col: number, background: Rgb): Rgb | null => {
    const ink = inkAt(shape, row, col);
    if (ink < 0.03) return null;
    const color = isMark(col) ? markColor : wordColor;
    return ink > 0.97 ? color : blend(background, color, ink);
  };

  const halfBlockCell = (top: Rgb | null, bottom: Rgb | null, background: Rgb): string => {
    // Reset first so an empty cell never inherits the previous cell's background.
    if (!top && !bottom) return `${RESET} `;
    if (top && bottom && top.join() === bottom.join()) return `\u001b[0;${bgTruecolor(top)}m `;
    if (!top && bottom) return `\u001b[0;${fgTruecolor(bottom)}m▄`;
    if (top && !bottom) return `\u001b[0;${bgTruecolor(top)};${fgTruecolor(background)}m▄`;
    return `\u001b[0;${bgTruecolor(top as Rgb)};${fgTruecolor(bottom as Rgb)}m▄`;
  };

  const markSgr = (): string => {
    if (mode === 'truecolor') return fgTruecolor(markColor);
    if (mode === 'ansi256') return `38;5;${nearestXterm(markColor)}`;
    // Bright green washes out on a light background.
    return colors.light ? '32' : '92';
  };
  // The wordmark uses the nearest index of the reported text color; without one it keeps
  // the terminal's default text color.
  const wordSgr = (): string => {
    if (mode === 'ansi256' && colors.foreground) return `38;5;${nearestXterm(colors.foreground)}`;
    return '39';
  };
  const markCode = markSgr();
  const wordCode = wordSgr();

  const glyphCell = (row: number, col: number): string => {
    const top = inkAt(shape, row, col) >= 0.5;
    const bottom = inkAt(shape, row + 1, col) >= 0.5;
    const colored = mode !== 'none';
    // Reset first so a cell never inherits the previous cell's reverse video.
    if (!top && !bottom) return colored ? `${RESET} ` : ' ';
    if (!colored) return top && bottom ? '█' : top ? '▀' : '▄';
    const code = isMark(col) ? markCode : wordCode;
    // Some terminals draw block glyphs shorter than the cell, leaving gaps between rows.
    // A reverse-video space fills the whole cell instead.
    if (top && bottom) return `\u001b[0;${code};7m `;
    return `\u001b[0;${code}m${top ? '▀' : '▄'}`;
  };

  const background = mode === 'truecolor' ? colors.background : undefined;
  const colored = mode !== 'none';

  const lines: string[] = [];
  for (let row = 0; row < ROWS; row += 2) {
    const cells: string[] = [];
    for (let col = 0; col < gridWidth; col++) {
      cells.push(
        background
          ? halfBlockCell(
              halfBlockPixel(row, col, background),
              halfBlockPixel(row + 1, col, background),
              background,
            )
          : glyphCell(row, col),
      );
    }
    const isBlank = (cell: string | undefined) => cell === ' ' || cell === `${RESET} `;
    while (cells.length > 0 && isBlank(cells[cells.length - 1])) cells.pop();

    let line = cells.join('');
    if (colored) line += RESET;
    if (row / 2 === 5 && version) {
      // Cells map one to one with grid columns, so pad out to the full grid.
      const padding = ' '.repeat(gridWidth - cells.length + VERSION_GAP);
      line += padding + (colored ? `\u001b[2m${version}${RESET}` : version);
    }
    lines.push(line);
  }
  return lines;
}
