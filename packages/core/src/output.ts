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

// Control characters, plus the Unicode line and paragraph separators.
const terminalControls = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const controlsButNewlineAndTab = /(?![\n\t])[\p{Cc}\p{Zl}\p{Zp}]/gu;

/**
 * The text with nothing a terminal acts on, so server text can't color, retitle or clear it.
 * On one line unless `keepLineBreaks` is set, which also keeps tabs.
 */
export function printable(text: string, options: { keepLineBreaks?: boolean } = {}): string {
  if (!options.keepLineBreaks) return text.replace(terminalControls, ' ');
  return text.replace(/\r\n/g, '\n').replace(controlsButNewlineAndTab, ' ');
}
