import { nearestXterm, palette } from '../style.ts';
import { GAP_COLUMNS } from './logo.ts';
import { type BannerShape, inkAt } from './shapes-lookup.ts';

export type Rgb = [number, number, number];
export type ColorMode = 'truecolor' | 'ansi256' | 'ansi16' | 'none';

export interface BannerColors {
  background?: Rgb;
  foreground?: Rgb;
  /** The terminal background is light. */
  light: boolean;
}

const VERSION_GAP = 3;
const RESET = '\u001b[0m';

/** Columns the banner takes; an empty version means no tag and no gap before it. */
export function bannerWidth(shape: BannerShape, version: string): number {
  const logo = shape.markCols + GAP_COLUMNS + shape.wordCols;
  return version ? logo + VERSION_GAP + version.length : logo;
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

const fgTruecolor = (color: Rgb) => `38;2;${color.join(';')}`;
const bgTruecolor = (color: Rgb) => `48;2;${color.join(';')}`;

export function renderBanner(
  shape: BannerShape,
  colors: BannerColors,
  mode: ColorMode,
  version: string,
): string[] {
  const gridWidth = shape.markCols + GAP_COLUMNS + shape.wordCols;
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
    if (mode === 'ansi256') return `38;5;${nearestXterm(...markColor)}`;
    // Bright green washes out on a light background.
    return colors.light ? '32' : '92';
  };
  // In 256 colors the wordmark takes the index nearest the reported text color. Otherwise, and
  // without a reported color, it keeps the terminal's default text color.
  const wordSgr = (): string => {
    if (mode === 'ansi256' && colors.foreground)
      return `38;5;${nearestXterm(...colors.foreground)}`;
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
  const rows = shape.capPx + 4;
  // The tag sits on the line holding the bottom of the wordmark's capitals.
  const tagLine = shape.capPx / 2 - 1;
  for (let row = 0; row < rows; row += 2) {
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
    if (row / 2 === tagLine && version) {
      // Cells map one to one with grid columns, so pad out to the full grid.
      const padding = ' '.repeat(gridWidth - cells.length + VERSION_GAP);
      line += padding + (colored ? `\u001b[2m${version}${RESET}` : version);
    }
    lines.push(line);
  }
  return lines;
}
