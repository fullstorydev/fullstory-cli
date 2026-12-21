import { EnvVar } from '../env.ts';
import { isFalse, isPersonAtTerminal, type OutputMode, type Terminal } from '../output.ts';
import { style } from '../style.ts';
import {
  type BannerColors,
  bannerWidth,
  type ColorMode,
  type Rgb,
  renderBanner,
} from './render.ts';
import { nearestShape } from './shapes-lookup.ts';
import { queryTerminal, type TerminalInfo } from './terminal-query.ts';

type Env = Readonly<Record<string, string | undefined>>;

const DEFAULT_CELL_ASPECT = 0.5;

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

export function colorMode(stream: NodeJS.WriteStream, env: Env): ColorMode {
  if (env.NO_COLOR) return 'none';
  if (env.FORCE_COLOR === '0') return 'none';
  if (env.TERM === 'dumb') return 'none';
  // Some terminals draw 24-bit color but report less to Node's depth check.
  const colorTerm = env.COLORTERM?.trim().toLowerCase();
  if (colorTerm === 'truecolor' || colorTerm === '24bit') return 'truecolor';
  switch (stream.getColorDepth?.()) {
    case 24:
      return 'truecolor';
    case 8:
      return 'ansi256';
    case 4:
      return 'ansi16';
    default:
      return 'none';
  }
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

    // Slow replies over SSH would echo as garbage once raw mode is restored.
    // Dumb consoles never answer, so every command would wait out the timeout.
    const overSsh = Boolean(env.SSH_CONNECTION || env.SSH_TTY);
    const dumb = !env.TERM || env.TERM === 'dumb';
    const info = overSsh || dumb ? {} : await query();
    // Ctrl-C during the query: the command is being interrupted, print nothing.
    if (info.interrupted) return;
    const mode = colorMode(stderr, env);
    const shape = nearestShape(info.cellAspect ?? DEFAULT_CELL_ASPECT);

    // The tag reads `v1.4.0`; width and drawing must use the same text.
    const tag = version.startsWith('v') ? version : `v${version}`;
    const columns = stderr.columns;
    // Without room for the version tag the logo alone still fits in 3 fewer columns.
    const logoWidth = bannerWidth(shape, '') - 3;
    if (!columns || columns < logoWidth) {
      const header = `Fullstory CLI ${version}`;
      stderr.write(`${mode === 'none' ? header : style.accent(header)}\n\n`);
      return;
    }

    const colors: BannerColors = {
      ...(info.background && { background: info.background }),
      ...(info.foreground && { foreground: info.foreground }),
      light: isLightBackground(info, env),
    };
    stderr.write(
      `${renderBanner(shape, colors, mode, columns >= bannerWidth(shape, tag) ? tag : '').join('\n')}\n\n`,
    );
  } catch {
    // The banner is decoration; never let it break a command.
  }
}
