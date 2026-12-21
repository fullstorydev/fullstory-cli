import { describe, expect, it } from 'vitest';
import { type BannerColors, bannerWidth, renderBanner } from '../../src/banner/render.ts';
import { smallShapes } from '../../src/banner/shapes.ts';
import { inkAt, nearestShape } from '../../src/banner/shapes-lookup.ts';

const shape = nearestShape(0.475);
const dark: BannerColors = { background: [33, 39, 51], foreground: [230, 230, 230], light: false };
const esc = '\u001b';
const visible = (line: string) => line.replaceAll(new RegExp(`${esc}\\[[0-9;]*m`, 'g'), '');

describe('renderBanner', () => {
  it('truecolor dark paints lime backgrounds and a dim version tag', () => {
    const lines = renderBanner(shape, dark, 'truecolor', 'v1.4.0');
    expect(lines).toHaveLength(8);
    expect(lines[5]).toContain(`   ${esc}[2mv1.4.0${esc}[0m`);
    expect(lines.slice(0, 3).join('\n')).toContain('48;2;162;222;140');
    for (const line of lines) expect(line.endsWith(`${esc}[0m`)).toBe(true);
  });

  it('draws the small size in 6 lines with the tag on its capitals baseline', () => {
    const small = nearestShape(0.475, smallShapes);
    const lines = renderBanner(small, dark, 'truecolor', 'v1.4.0');
    expect(lines).toHaveLength(6);
    expect(visible(lines[3] ?? '')).toHaveLength(bannerWidth(small, 'v1.4.0'));
    expect(lines.filter(line => line.includes('v1.4.0'))).toHaveLength(1);
  });

  it('puts the version three columns after the grid', () => {
    const lines = renderBanner(shape, dark, 'truecolor', 'v1.4.0');
    expect(visible(lines[5] ?? '')).toHaveLength(bannerWidth(shape, 'v1.4.0'));
  });

  it('uses the dark logo circle color on light terminals', () => {
    const text = renderBanner(
      shape,
      { background: [255, 255, 255], light: true },
      'truecolor',
      'v1',
    ).join('\n');
    expect(text).toContain('19;80;80');
    expect(text).not.toContain('162;222;140');
  });

  it('truecolor without a background never sets a background color', () => {
    const text = renderBanner(shape, { light: false }, 'truecolor', 'v1').join('\n');
    expect(text).toContain('38;2;162;222;140');
    expect(text).not.toMatch(/\[[0-9;]*48;/);
    expect(text).not.toContain('█');
  });

  it('none mode emits no escape codes', () => {
    const lines = renderBanner(shape, dark, 'none', 'v1.4.0');
    expect(lines).toHaveLength(8);
    expect(lines.join('\n')).not.toContain(esc);
    expect(lines.join('\n')).toContain('█');
    expect(lines[5]).toContain('   v1.4.0');
  });

  it('ansi256 uses indexed colors only', () => {
    const text = renderBanner(shape, dark, 'ansi256', 'v1').join('\n');
    expect(text).toContain('38;5;');
    expect(text).not.toContain('38;2;');
    expect(text).not.toMatch(/\[[0-9;]*48;/);
  });

  it('ansi16 uses plain green for the mark on a light background', () => {
    const text = renderBanner(shape, { light: true }, 'ansi16', 'v1').join('\n');
    expect(text).toContain(';32;');
    expect(text).not.toContain(';92');
  });

  it('omits the version tag when the version is empty', () => {
    const lines = renderBanner(shape, dark, 'none', '');
    expect(lines).toHaveLength(8);
    expect(lines.every(line => line === line.trimEnd())).toBe(true);
  });

  it('ansi16 uses bright green for the mark and default for the wordmark', () => {
    const text = renderBanner(shape, dark, 'ansi16', 'v1').join('\n');
    expect(text).toContain(';92');
    expect(text).toContain(';39');
    expect(text).not.toContain('38;');
  });
});

describe('bannerWidth', () => {
  it('adds the grid, gap and version', () => {
    expect(bannerWidth(shape, 'v1.4.0')).toBe(24 + 2 + 56 + 3 + 6);
  });

  it('leaves out the gap when there is no version', () => {
    expect(bannerWidth(shape, '')).toBe(24 + 2 + 56);
  });
});

type Color = string | undefined;

// Plays the output like a terminal: returns top/bottom pixel colors per cell.
function interpret(line: string): { top: Color; bottom: Color }[] {
  const cells: { top: Color; bottom: Color }[] = [];
  let fg: Color;
  let bg: Color;
  let reversed = false;
  const pattern = new RegExp(`${esc}\\[([0-9;]*)m|(.)`, 'gsu');
  for (const match of line.matchAll(pattern)) {
    if (match[2] === undefined) {
      const codes = (match[1] ?? '').split(';').map(Number);
      for (let i = 0; i < codes.length; i++) {
        const code = codes[i];
        if (code === 0) {
          fg = undefined;
          bg = undefined;
          reversed = false;
        } else if (code === 7) {
          reversed = true;
        } else if (code === 38 || code === 48) {
          const length = codes[i + 1] === 5 ? 1 : 3;
          const value = codes.slice(i + 2, i + 2 + length).join(',');
          if (code === 38) fg = value;
          else bg = value;
          i += 1 + length;
        } else if (code === 39) {
          fg = 'default';
        } else if (code !== undefined && code >= 90 && code <= 97) {
          fg = String(code);
        }
      }
      continue;
    }
    const glyph = match[2];
    if (glyph === '▄') cells.push({ top: bg, bottom: fg });
    else if (glyph === '▀') cells.push({ top: fg, bottom: bg });
    else if (glyph === '█') cells.push({ top: fg, bottom: fg });
    else if (reversed) cells.push({ top: fg, bottom: fg });
    else cells.push({ top: bg, bottom: bg });
  }
  return cells;
}

describe('terminal interpretation', () => {
  it('draws empty pixels blank and solid pixels in full color', () => {
    const lines = renderBanner(shape, dark, 'truecolor', 'v1.4.0');
    const lime = '162,222,140';
    const word = '230,230,230';
    const terminalBackground = '33,39,51';
    let solid = 0;
    lines.forEach((line, lineIndex) => {
      const cells = interpret(line);
      for (let col = 0; col < shape.markCols + 2 + shape.wordCols; col++) {
        const cell = cells[col] ?? { top: undefined, bottom: undefined };
        [cell.top, cell.bottom].forEach((rendered, half) => {
          const ink = inkAt(shape, lineIndex * 2 + half, col);
          if (ink < 0.03) expect([undefined, terminalBackground]).toContain(rendered);
          if (ink > 0.97) {
            solid++;
            expect(rendered).toBe(col < shape.markCols ? lime : word);
          }
        });
      }
    });
    expect(solid).toBeGreaterThan(100);
  });
});

describe('encodings', () => {
  const sgrCodes = (lines: string[]) =>
    new Set(
      [...lines.join('').matchAll(new RegExp(`${esc}\\[([0-9;]*)m`, 'g'))].map(m =>
        (m[1] ?? '').replace(/^0;/, '').replace(/;7$/, ''),
      ),
    );

  it('glyph-only glyphs keep the right half colored', () => {
    const lines = renderBanner(shape, dark, 'ansi16', 'v1.4.0');
    lines.forEach((line, lineIndex) => {
      const cells = interpret(line);
      for (let col = 0; col < shape.markCols + 2 + shape.wordCols; col++) {
        const cell = cells[col] ?? { top: undefined, bottom: undefined };
        [cell.top, cell.bottom].forEach((rendered, half) => {
          const inked = inkAt(shape, lineIndex * 2 + half, col) >= 0.5;
          expect(rendered !== undefined).toBe(inked);
        });
      }
    });
  });

  it('truecolor without a background leaves the wordmark on the default color', () => {
    const codes = sgrCodes(
      renderBanner(shape, { foreground: [230, 230, 230], light: false }, 'truecolor', 'v1'),
    );
    expect(codes).toContain('39');
    expect(codes).toContain('38;2;162;222;140');
    expect(codes).not.toContain('38;2;230;230;230');
  });

  it('ansi256 colors the wordmark with the nearest index', () => {
    const codes = sgrCodes(renderBanner(shape, dark, 'ansi256', 'v1'));
    expect(codes).toContain('38;5;150');
    expect(codes).toContain('38;5;254');
    expect(codes).not.toContain('39');
  });

  it('ansi256 maps the dark logo circle color to 23', () => {
    const codes = sgrCodes(renderBanner(shape, { light: true }, 'ansi256', 'v1'));
    expect(codes).toContain('38;5;23');
  });

  it('ansi16 uses 92 for the mark and 39 for the wordmark', () => {
    const codes = sgrCodes(renderBanner(shape, dark, 'ansi16', 'v1'));
    const colorCodes = new Set(
      [...codes].flatMap(code => (code ?? '').split(';')).filter(c => !['0', '2', '7'].includes(c)),
    );
    expect([...colorCodes].sort()).toEqual(['39', '92']);
  });

  it('colored glyph-only output fills solid cells without full-block glyphs', () => {
    for (const mode of ['truecolor', 'ansi256', 'ansi16'] as const) {
      const text = renderBanner(shape, { light: false }, mode, 'v1').join('\n');
      expect(text).not.toContain('█');
      expect(text).toContain(';7m ');
    }
  });

  it('half-block cells start with a reset', () => {
    const cells = renderBanner(shape, dark, 'truecolor', 'v1')
      .join('')
      .split(esc)
      .slice(1)
      .filter(cell => !cell.startsWith('[2m'));
    for (const cell of cells) expect(cell.startsWith('[0')).toBe(true);
  });

  it('light mode without a foreground blends toward the dark default text color', () => {
    const lines = renderBanner(
      shape,
      { background: [255, 255, 255], light: true },
      'truecolor',
      'v1',
    );
    const colors = lines.flatMap(line => interpret(line).flatMap(cell => [cell.top, cell.bottom]));
    expect(colors).toContain('29,31,32');
  });
});
