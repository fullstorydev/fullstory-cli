import { EnvVar } from './env.ts';
import { errorCodeName } from './exit-codes.ts';

type Env = Readonly<Record<string, string | undefined>>;

export type OutputFormat = 'json' | 'text';

/** How the CLI should talk to whoever is running it. */
export interface OutputMode {
  format: OutputFormat;
  /** The coding agent running the CLI, or undefined for a person or a script. */
  agent: string | undefined;
  ci: boolean;
}

export interface Terminal {
  stdinIsTTY: boolean;
  stdoutIsTTY: boolean;
}

// Env vars coding agents set for the commands they run, checked in order.
// Cursor's and Replit's own terminals set other markers too, so those are left out.
const agentMarkers: ReadonlyArray<readonly [envVar: string, agent: string]> = [
  ['CLAUDECODE', 'claude-code'],
  ['CLAUDE_CODE', 'claude-code'],
  ['CODEX_SANDBOX', 'codex'],
  ['CODEX_CI', 'codex'],
  ['CODEX_THREAD_ID', 'codex'],
  ['CURSOR_AGENT', 'cursor'],
  ['GEMINI_CLI', 'gemini-cli'],
  ['CLINE_ACTIVE', 'cline'],
  ['OPENCODE', 'opencode'],
  ['OPENCODE_CLIENT', 'opencode'],
  ['AUGMENT_AGENT', 'augment'],
  ['ANTIGRAVITY_AGENT', 'antigravity'],
  ['COPILOT_MODEL', 'github-copilot'],
  ['COPILOT_ALLOW_ALL', 'github-copilot'],
];

const ciMarkers = [
  'GITHUB_ACTIONS',
  'GITLAB_CI',
  'CIRCLECI',
  'BUILDKITE',
  'JENKINS_URL',
  'TF_BUILD',
] as const;

const trueValues = new Set(['1', 'true', 'yes']);
const falseValues = new Set(['0', 'false', 'no']);

/** True for `0`, `false` or `no`, so `AI_AGENT=0` or `FULLSTORY_NO_UPDATE_CHECK=false` reads as off. */
export function isFalse(value: string | undefined): boolean {
  const setting = normalized(value);
  return setting !== undefined && falseValues.has(setting);
}

/** True for `1`, `true` or `yes`, as FULLSTORY_AGENT and FULLSTORY_BACKEND_COMPARE read them. */
export function isTrue(value: string | undefined): boolean {
  const setting = normalized(value);
  return setting !== undefined && trueValues.has(setting);
}

function normalized(value: string | undefined): string | undefined {
  const trimmed = value?.trim().toLowerCase();
  return trimmed ? trimmed : undefined;
}

export function detectAgent(env: Env): string | undefined {
  const override = normalized(env[EnvVar.Agent]);
  if (override && falseValues.has(override)) return undefined;
  if (isTrue(override)) return 'unknown';

  // AI_AGENT is the generic convention: its value names the agent.
  const generic = env.AI_AGENT?.trim();
  if (generic && !isFalse(generic)) return generic;

  return agentMarkers.find(([envVar]) => env[envVar]?.trim() && !isFalse(env[envVar]))?.[1];
}

export function isCI(env: Env): boolean {
  const ci = normalized(env.CI);
  if (ci) return !falseValues.has(ci);
  return ciMarkers.some(envVar => Boolean(env[envVar]));
}

function requestedFormat(env: Env, jsonFlag: boolean): OutputFormat | undefined {
  if (jsonFlag) return 'json';
  const format = normalized(env[EnvVar.Output]);
  return format === 'json' || format === 'text' ? format : undefined;
}

/** Agents and pipes get JSON by default, people at a terminal get text. */
export function resolveOutputMode(env: Env, terminal: Terminal, jsonFlag: boolean): OutputMode {
  const agent = detectAgent(env);
  const format =
    requestedFormat(env, jsonFlag) ?? (agent || !terminal.stdoutIsTTY ? 'json' : 'text');
  return { format, agent, ci: isCI(env) };
}

/** True only when a person can read the output and answer a prompt. */
export function isPersonAtTerminal(mode: OutputMode, terminal: Terminal): boolean {
  return (
    mode.format === 'text' &&
    mode.agent === undefined &&
    !mode.ci &&
    terminal.stdinIsTTY &&
    terminal.stdoutIsTTY
  );
}

/** The error JSON contract: `{ error: { code, message, hint? } }`. */
export function errorJson(exitCode: number, message: string, hint?: string) {
  return { error: { code: errorCodeName(exitCode), message, ...(hint && { hint }) } };
}

/**
 * The format for output that no Fullstory command controls: oclif's built-ins, hooks, errors
 * before a command runs, and the CLI's own Ctrl-C and crash reports. Reads `--json` straight from argv.
 */
export function processOutputFormat(): OutputFormat {
  const jsonFlag = process.argv.slice(2).includes('--json');
  return resolveOutputMode(process.env, currentTerminal(), jsonFlag).format;
}

export function currentTerminal(): Terminal {
  return { stdinIsTTY: Boolean(process.stdin.isTTY), stdoutIsTTY: Boolean(process.stdout.isTTY) };
}

// One terminal escape sequence, or one other character a terminal acts on: CSI (ESC [ or 8-bit),
// OSC, DCS, SOS, PM and APC strings up to their terminator (or the end of the text), a two-byte
// ESC sequence, then any other control character or Unicode line or paragraph separator.
const terminalControl = new RegExp(
  [
    String.raw`(?:\x1b\[|\x9b)[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]`,
    String.raw`(?:\x1b[\]PX^_]|[\x90\x98\x9d\x9e\x9f])[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)?`,
    String.raw`\x1b[\x20-\x7e]`,
    String.raw`[\p{Cc}\p{Zl}\p{Zp}]`,
  ].join('|'),
  'gu',
);
// Colors are harmless, and oclif styles some of its own messages with them. `hidesText` finds the
// one that isn't.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching an escape sequence is the point.
const color = /^\x1b\[[0-9;:]*m$/;
// Characters that reorder the text after them, so it reads differently than it is.
const directionOverrides = /[\u202a-\u202e\u2066-\u2069]/g;

/**
 * A color sequence that hides text (SGR 8, also written `8:1`). In `38;5;8`, the 8 is a color
 * number.
 */
function hidesText(sequence: string): boolean {
  const params = sequence.slice(2, -1).split(';');
  for (let index = 0; index < params.length; index++) {
    const param = params[index] ?? '';
    if (/^[345]8$/.test(param)) {
      // Extended color: `5;n` or `2;r;g;b` follow. The `38:5:n` form is one param.
      index += params[index + 1] === '5' ? 2 : params[index + 1] === '2' ? 4 : 0;
    } else if (Number(param.split(':')[0]) === 8) {
      return true;
    }
  }
  return false;
}

/**
 * The text with nothing a terminal acts on except color sequences (`ESC [ ... m`), so server text
 * can't retitle, clear or move around the terminal. Other escape sequences, the 8-bit forms
 * included, are removed whole, and so is a color sequence that hides text (SGR 8). Other control
 * characters become spaces, and characters that override text direction are removed. On one line
 * unless `keepLineBreaks` is set, which also keeps tabs.
 */
export function printable(text: string, options: { keepLineBreaks?: boolean } = {}): string {
  const source = options.keepLineBreaks ? text.replace(/\r\n/g, '\n') : text;
  return source.replace(directionOverrides, '').replace(terminalControl, match => {
    if (color.test(match) && !hidesText(match)) return match;
    if (match.length > 1) return '';
    if (options.keepLineBreaks && (match === '\n' || match === '\t')) return match;
    return ' ';
  });
}

const jsonEscapes = /[\u0080-\u009f\u202a-\u202e\u2066-\u2069]/g;

/**
 * JSON text with 8-bit control characters and direction overrides written as `\u` escapes.
 * JSON.stringify leaves them as they are, and a terminal may act on them or show the text
 * reversed. The parsed value is the same.
 */
export function terminalSafeJson(text: string): string {
  return text.replace(
    jsonEscapes,
    character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/**
 * Characters that don't show as themselves: controls, format and other invisible characters, line
 * and paragraph separators, the blank Braille pattern, and every space but a plain one.
 */
const hidden = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]|(?! )\p{Zs}/gu;
const notPrintableAscii = /[^\x20-\x7e]/gu;

/**
 * A value as JSON text for a message, with every character that doesn't show as itself written
 * as a `\u` escape. With `ascii`, every character outside printable ASCII is escaped too, so
 * look-alike letters show.
 */
export function quoted(value: unknown, options: { ascii?: boolean } = {}): string | undefined {
  return JSON.stringify(value)?.replace(options.ascii ? notPrintableAscii : hidden, character =>
    Array.from(
      { length: character.length },
      (_, index) => `\\u${character.charCodeAt(index).toString(16).padStart(4, '0')}`,
    ).join(''),
  );
}

/** "1 session", "2 sessions": a count with its noun. */
export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}
