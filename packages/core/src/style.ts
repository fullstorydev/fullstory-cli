import ansis from 'ansis';
import stringWidth from 'string-width';

/** Brand colors. Anything colored in the CLI starts from these. */
export const palette = {
  lime: '#a2de8c',
  logoCircle: '#135050',
  evergreen: '#0e3c3c',
  teal: '#6eb9a5',
  seafoam: '#76e2d0',
} as const;

/** Text painters. ansis drops the codes when NO_COLOR is set or the output is not a terminal. */
export const style = {
  heading: (text: string): string => ansis.bold(text),
  dim: (text: string): string => ansis.dim(text),
  accent: (text: string): string => ansis.hex(palette.lime)(text),
  success: (text: string): string => ansis.green(text),
  warning: (text: string): string => ansis.yellow(text),
  error: (text: string): string => ansis.red(text),
  code: (text: string): string => ansis.hex(palette.teal)(text),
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

/** Columns the text takes on screen: escape codes count 0, wide characters 2. */
export function displayWidth(text: string): number {
  return stringWidth(text);
}
