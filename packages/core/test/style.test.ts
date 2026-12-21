import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { asciiOnly, displayWidth, style } from '../src/style.ts';

describe('displayWidth', () => {
  it('counts wide characters as two columns', () => {
    expect(displayWidth('😀')).toBe(2);
    expect(displayWidth('日本')).toBe(4);
  });

  it('ignores escape codes', () => {
    expect(displayWidth('\u001b[31mab\u001b[39m')).toBe(2);
  });
});

describe('style', () => {
  it('returns plain text when NO_COLOR is set', () => {
    for (const paint of Object.values(style)) expect(paint('x')).toBe('x');
  });

  it('paints the accent in brand lime when color is forced', () => {
    const { NO_COLOR: _noColor, ...env } = process.env;
    const result = spawnSync(process.execPath, ['packages/core/test/fixtures/print-styles.ts'], {
      env: { ...env, FORCE_COLOR: '3' },
      encoding: 'utf8',
    });
    expect(result.stdout).toContain('\u001b[38;2;162;222;140m');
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
});
