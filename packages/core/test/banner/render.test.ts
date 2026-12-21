import { describe, expect, it } from 'vitest';
import { type BannerColors, bannerWidth, renderBanner } from '../../src/banner/render.ts';
import { nearestShape } from '../../src/banner/shapes-lookup.ts';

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
    expect(text).toContain('█');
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

  it('ansi16 uses bright green for the mark and default for the wordmark', () => {
    const text = renderBanner(shape, dark, 'ansi16', 'v1').join('\n');
    expect(text).toContain('[92m');
    expect(text).toContain('[39m');
    expect(text).not.toContain('38;');
  });
});

describe('bannerWidth', () => {
  it('adds the grid, gap and version', () => {
    expect(bannerWidth(shape, 'v1.4.0')).toBe(24 + 2 + 56 + 3 + 6);
  });
});
