import { EnvVar } from '../env.ts';
import { isFalse, isPersonAtTerminal, type OutputMode, type Terminal } from '../output.ts';
import { asciiOnly, colorLevel, nearestXterm } from '../style.ts';
import {
  type BannerColors,
  bannerWidth,
  type ColorMode,
  type Rgb,
  renderBanner,
} from './render.ts';
import { smallShapes } from './shapes.ts';
import { nearestShape } from './shapes-lookup.ts';
import { queryTerminal, type TerminalInfo } from './terminal-query.ts';

type Env = Readonly<Record<string, string | undefined>>;

const DEFAULT_CELL_ASPECT = 0.5;
// The header in brand lime, at the color level of stderr (the style kit follows stdout).
const LIME: Rgb = [162, 222, 140];
const ACCENT: Record<ColorMode, string> = {
  truecolor: `38;2;${LIME.join(';')}`,
  ansi256: `38;5;${nearestXterm(...LIME)}`,
  ansi16: '92',
  none: '',
};
const INTERRUPT_WAIT_MS = 1000;
const NARROWEST = Math.min(...smallShapes.map(shape => bannerWidth(shape, '')));

/** Only a person at a terminal sees the banner: never agents, pipes, JSON or CI. */
export function shouldShowBanner(input: {
  env: Env;
  mode: OutputMode;
  terminal: Terminal;
  stderrIsTTY: boolean;
  argv: readonly string[];
}): boolean {
  const { env, mode, terminal, stderrIsTTY, argv } = input;
  if (!isPersonAtTerminal(mode, terminal)) return false;
  if (!stderrIsTTY) return false;
  if (argv.includes('--no-banner')) return false;
  const hide = env[EnvVar.NoBanner];
  return !hide?.trim() || isFalse(hide);
}

const MODES: readonly ColorMode[] = ['none', 'ansi16', 'ansi256', 'truecolor'];

// Same rules as the style kit, for the stream the banner writes to.
export function colorMode(stream: NodeJS.WriteStream, env: Env): ColorMode {
  return MODES[colorLevel(stream, env)] ?? 'none';
}

// WCAG relative luminance: channels are linearized first, so mid grays read as dark.
function luminance(color: Rgb): number {
  const [red, green, blue] = color.map(channel => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

// COLORFGBG ends with the background's palette index; 7 and 15 are the light ones.
function isLightBackground(info: TerminalInfo, env: Env): boolean {
  if (info.background) return luminance(info.background) > 0.5;
  const background = env.COLORFGBG?.split(';').pop();
  return background === '7' || background === '15';
}

/** Prints the welcome banner to stderr. Never throws: a failed banner is just no banner. */
export async function printBanner(options: {
  version: string;
  /**
   * Print the one-line header when the banner can't show (too narrow, or a locale that isn't
   * UTF-8). The home screen has its own.
   */
  header?: boolean;
  env?: Env;
  stdin?: NodeJS.ReadStream;
  stderr?: NodeJS.WriteStream;
  query?: () => Promise<TerminalInfo>;
}): Promise<void> {
  try {
    const { version } = options;
    const env = options.env ?? process.env;
    const stdin = options.stdin ?? process.stdin;
    const stderr = options.stderr ?? process.stderr;
    const query =
      options.query ??
      (() =>
        queryTerminal({
          input: stdin,
          output: stderr,
          columns: stderr.columns ?? 0,
          rows: stderr.rows ?? 0,
        }));

    const columns = stderr.columns ?? 0;
    const showHeader = (): void => {
      if (options.header === false) return;
      const header = `Fullstory CLI ${version}`;
      const accent = ACCENT[colorMode(stderr, env)];
      stderr.write(`${accent ? `\u001b[${accent}m${header}\u001b[39m` : header}\n\n`);
    };
    // Too narrow for even the smallest banner, or a locale that can't show block characters:
    // no need to wait on the terminal. The Linux console's font has the blocks, so only the
    // locale decides.
    if (columns < NARROWEST || asciiOnly({ ...env, TERM: '' })) {
      showHeader();
      return;
    }

    // Slow replies over SSH would echo as garbage once raw mode is restored.
    // Dumb consoles never answer, so every command would wait out the timeout.
    const overSsh = Boolean(env.SSH_CONNECTION || env.SSH_TTY);
    const dumb = !env.TERM || env.TERM === 'dumb';
    const info = overSsh || dumb ? {} : await query();
    // Ctrl-C or Ctrl-\ during the query: print nothing. The query re-raised the signal, which exits;
    // wait for it, so the command doesn't start (or fail on its flags) first.
    if (info.interrupted) {
      await new Promise(resolve => setTimeout(resolve, INTERRUPT_WAIT_MS));
      return;
    }
    const mode = colorMode(stderr, env);
    const aspect = info.cellAspect ?? DEFAULT_CELL_ASPECT;

    // The tag reads `v1.4.0`; width and drawing must use the same text.
    const tag = version.startsWith('v') ? version : `v${version}`;
    // The largest banner that fits: full size with the tag, then alone, then the small size.
    const choice = [nearestShape(aspect), nearestShape(aspect, smallShapes)]
      .flatMap(shape => [
        { shape, tag },
        { shape, tag: '' },
      ])
      .find(({ shape, tag: shown }) => bannerWidth(shape, shown) <= columns);
    if (!choice) {
      showHeader();
      return;
    }

    const colors: BannerColors = {
      ...(info.background && { background: info.background }),
      ...(info.foreground && { foreground: info.foreground }),
      light: isLightBackground(info, env),
    };
    stderr.write(`${renderBanner(choice.shape, colors, mode, choice.tag).join('\n')}\n\n`);
  } catch {
    // The banner is decoration; never let it break a command.
  }
}
