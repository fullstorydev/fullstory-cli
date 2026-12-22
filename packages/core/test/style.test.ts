import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { asciiOnly, colorLevel, displayWidth, nearestXterm, style } from '../src/style.ts';

describe('displayWidth', () => {
  it('counts wide characters as two columns', () => {
    expect(displayWidth('😀')).toBe(2);
    expect(displayWidth('日本')).toBe(4);
  });

  it('ignores escape codes', () => {
    expect(displayWidth('\u001b[31mab\u001b[39m')).toBe(2);
  });

  it('counts newer, joined and flag emoji as two columns', () => {
    for (const emoji of ['🫠', '🥲', '🪿', '🧑‍💻', '👍🏽', '🇺🇸', '1️⃣', '❤️']) {
      expect(displayWidth(emoji)).toBe(2);
    }
  });

  it('counts combining marks and invisible characters as zero', () => {
    expect(displayWidth('שָׁלוֹם')).toBe(4);
    expect(displayWidth('กี่')).toBe(1);
    expect(displayWidth('e\u0301')).toBe(1);
    expect(displayWidth('a\u200bb\u202ec')).toBe(3);
    expect(displayWidth('\ufe0f\u200d')).toBe(0);
  });

  it('counts a Korean syllable written in parts as two columns', () => {
    expect(displayWidth('한'.normalize('NFD'))).toBe(2);
    expect(displayWidth('한국어'.normalize('NFD'))).toBe(6);
  });

  it('counts wide scripts newer than the width table', () => {
    expect(displayWidth('\u{17000}\u{1b11f}')).toBe(4);
  });

  it('counts the soft hyphen and Hangul fillers that terminals draw', () => {
    expect(displayWidth('a\u00adb')).toBe(3);
    expect(displayWidth('\u3164')).toBe(2);
    expect(displayWidth('\uffa0')).toBe(1);
    expect(displayWidth('\u115f')).toBe(2);
    expect(displayWidth('\u115f\u1161')).toBe(2);
  });

  it('counts spacing vowel signs', () => {
    expect(displayWidth('का')).toBe(2);
    expect(displayWidth('தொ')).toBe(2);
    expect(displayWidth('กำ')).toBe(2);
  });

  it('keeps text-style symbols at one column', () => {
    expect(displayWidth('©→✔')).toBe(3);
  });

  it('ignores cursor and title sequences', () => {
    expect(displayWidth('\u001b[2Kab\u001b]0;title\u0007c')).toBe(3);
  });

  it('ignores the colon form and long parameters of color codes', () => {
    expect(displayWidth('\u001b[38:2::162:222:140mab\u001b[39m')).toBe(2);
    expect(displayWidth('\u001b[38;2;00162;222;140mab\u001b[39m')).toBe(2);
  });
});

const tty = (depth: number) => ({ isTTY: true, getColorDepth: () => depth });
const pipe = { isTTY: false, getColorDepth: () => 24 };

describe('colorLevel', () => {
  it('gives a pipe no color, even in CI or a truecolor terminal', () => {
    expect(colorLevel(pipe, { CI: 'true', COLORTERM: 'truecolor' })).toBe(0);
  });

  it('follows the terminal depth', () => {
    expect(colorLevel(tty(24), {})).toBe(3);
    expect(colorLevel(tty(8), {})).toBe(2);
    expect(colorLevel(tty(4), {})).toBe(1);
    expect(colorLevel(tty(1), {})).toBe(0);
  });

  it('trusts COLORTERM over a low reported depth', () => {
    expect(colorLevel(tty(8), { COLORTERM: 'truecolor' })).toBe(3);
    expect(colorLevel(tty(8), { COLORTERM: '24bit' })).toBe(3);
  });

  it('turns color off for NO_COLOR, FORCE_COLOR=0 and dumb terminals', () => {
    expect(colorLevel(tty(24), { NO_COLOR: '1' })).toBe(0);
    expect(colorLevel(tty(24), { NO_COLOR: '1', FORCE_COLOR: '3' })).toBe(0);
    expect(colorLevel(tty(24), { FORCE_COLOR: '0' })).toBe(0);
    expect(colorLevel(tty(24), { FORCE_COLOR: 'false' })).toBe(0);
    expect(colorLevel(tty(24), { TERM: 'dumb' })).toBe(0);
  });

  it('lets FORCE_COLOR color a pipe', () => {
    expect(colorLevel(pipe, { FORCE_COLOR: '3' })).toBe(3);
    expect(colorLevel(pipe, { FORCE_COLOR: '2' })).toBe(2);
    expect(colorLevel(pipe, { FORCE_COLOR: '1' })).toBe(1);
    expect(colorLevel(pipe, { FORCE_COLOR: '' })).toBe(1);
  });
});

describe('nearestXterm', () => {
  it('picks the cube or the gray ramp', () => {
    expect(nearestXterm(255, 0, 0)).toBe(196);
    expect(nearestXterm(128, 128, 128)).toBe(244);
  });
});

describe('style', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('returns plain text when NO_COLOR is set, even with FORCE_COLOR', () => {
    vi.stubEnv('FORCE_COLOR', '3');
    vi.stubEnv('NO_COLOR', '1');
    for (const paint of Object.values(style)) expect(paint('x')).toBe('x');
  });

  it('paints brand colors at each color level', () => {
    vi.stubEnv('NO_COLOR', undefined);
    vi.stubEnv('FORCE_COLOR', '3');
    expect(style.accent('x')).toBe('\u001b[38;2;162;222;140mx\u001b[39m');
    vi.stubEnv('FORCE_COLOR', '2');
    expect(style.accent('x')).toBe('\u001b[38;5;150mx\u001b[39m');
    vi.stubEnv('FORCE_COLOR', '1');
    expect(style.accent('x')).toBe('\u001b[92mx\u001b[39m');
    expect(style.heading('x')).toBe('\u001b[1mx\u001b[22m');
  });

  it('keeps the outer style after a nested one closes', () => {
    vi.stubEnv('NO_COLOR', undefined);
    vi.stubEnv('FORCE_COLOR', '1');
    expect(style.heading(`a ${style.dim('b')} c`)).toBe(
      '\u001b[1ma \u001b[2mb\u001b[22m\u001b[1m c\u001b[22m',
    );
    expect(style.accent(`a\u001b[31mb\u001b[0m c`)).toBe(
      '\u001b[92ma\u001b[31mb\u001b[0m\u001b[92m c\u001b[39m',
    );
  });

  it('reopens the outer style after compound codes that close it', () => {
    vi.stubEnv('NO_COLOR', undefined);
    vi.stubEnv('FORCE_COLOR', '1');
    expect(style.heading('a\u001b[22;39mb\u001b[0;31mc\u001b[31;1md')).toBe(
      '\u001b[1ma\u001b[22;39m\u001b[1mb\u001b[0;31m\u001b[1mc\u001b[31;1md\u001b[22m',
    );
  });

  it('leaves server colors whose values look like close codes alone', () => {
    vi.stubEnv('NO_COLOR', undefined);
    vi.stubEnv('FORCE_COLOR', '1');
    for (const code of ['38;5;0', '38;5;39', '38;2;0;128;255', '48;5;22', '38:5:39']) {
      expect(style.success(`a\u001b[${code}mb`)).toBe(`\u001b[32ma\u001b[${code}mb\u001b[39m`);
    }
    expect(style.success('a\u001b[38;5;0;39mb')).toBe(
      '\u001b[32ma\u001b[38;5;0;39m\u001b[32mb\u001b[39m',
    );
  });

  it('leaves empty text alone', () => {
    vi.stubEnv('NO_COLOR', undefined);
    vi.stubEnv('FORCE_COLOR', '3');
    expect(style.accent('')).toBe('');
  });

  // Launch sets NO_COLOR for --no-color after the kit is imported.
  const printStyles = (env: Record<string, string>) => {
    const {
      NO_COLOR: _noColor,
      FORCE_COLOR: _forceColor,
      CI: _ci,
      COLORTERM: _colorTerm,
      ...rest
    } = process.env;
    return spawnSync(process.execPath, [join(import.meta.dirname, 'fixtures/print-styles.ts')], {
      env: { ...rest, ...env },
      encoding: 'utf8',
    }).stdout;
  };

  it('honors NO_COLOR set after import', () => {
    expect(printStyles({ FORCE_COLOR: '3' })).toBe('\u001b[38;2;162;222;140mx\u001b[39m|x');
  });

  it('writes no codes to a pipe in CI or a truecolor terminal', () => {
    expect(printStyles({ CI: 'true', COLORTERM: 'truecolor' })).toBe('x|x');
  });
});

describe('asciiOnly', () => {
  it('is false for a UTF-8 locale', () => {
    expect(asciiOnly({ LANG: 'en_US.UTF-8' })).toBe(false);
  });

  it('is true when no locale mentions UTF-8', () => {
    expect(asciiOnly({ LANG: 'C' })).toBe(true);
  });

  it('is true on the Linux console even with a UTF-8 locale', () => {
    expect(asciiOnly({ TERM: 'linux', LANG: 'en_US.UTF-8' })).toBe(true);
  });

  it('lets the first non-empty locale variable decide', () => {
    expect(asciiOnly({ LC_ALL: 'C', LANG: 'en_US.UTF-8' })).toBe(true);
    expect(asciiOnly({ LC_ALL: '', LC_CTYPE: 'en_US.UTF-8', LANG: 'C' })).toBe(false);
  });

  it('is true when no locale is set', () => {
    expect(asciiOnly({})).toBe(true);
  });
});
