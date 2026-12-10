import * as prompts from '@clack/prompts';
import { ExitCode, FullstoryError } from '@fullstory/cli-core';
import colors from 'picocolors';
import { CancelledError, type SetupOptions } from '../options.ts';
import { claudeDesktop, cursor, vscode, windsurf, zed } from './apps.ts';
import { claudeCode } from './claude-code.ts';
import { codexCli } from './codex.ts';
import { geminiCli } from './gemini.ts';
import type { AgentDefinition, DetectedAgent } from './types.ts';

/** Ordered by preference: terminal agents first (fully automated), then apps. */
export const AGENTS: AgentDefinition[] = [
  claudeCode,
  codexCli,
  geminiCli,
  cursor,
  windsurf,
  vscode,
  zed,
  claudeDesktop,
];

export async function detectAgents(): Promise<DetectedAgent[]> {
  const results = await Promise.all(AGENTS.map(agent => agent.detect().catch(() => null)));
  return results.filter((r): r is DetectedAgent => r !== null);
}

/** Sentinel returned when the user wants the raw prompt instead of a launch. */
export const MANUAL_CHOICE = 'manual';

export async function chooseAgent(
  detected: DetectedAgent[],
  options: Pick<SetupOptions, 'agent'>,
): Promise<DetectedAgent | typeof MANUAL_CHOICE> {
  if (options.agent) {
    const match = detected.find(d => d.definition.id === options.agent);
    if (match) return match;
    if (options.agent === MANUAL_CHOICE) return MANUAL_CHOICE;
    throw new FullstoryError(
      `Agent '${options.agent}' was not detected. Detected: ${
        detected.map(found => found.definition.id).join(', ') || 'none'
      }.`,
      {
        exitCode: ExitCode.Usage,
        hint: `Pass --agent ${MANUAL_CHOICE} to copy the prompt instead.`,
      },
    );
  }

  if (detected.length === 0) {
    prompts.log.warn(
      'No coding agent detected (looked for Claude Code, Codex CLI, Gemini CLI, Cursor, Windsurf, VS Code, Zed, Claude Desktop).',
    );
    return MANUAL_CHOICE;
  }

  const choice = await prompts.select({
    message: 'Which coding agent should run the install?',
    options: [
      ...detected.map(d => ({
        value: d.definition.id,
        label: d.definition.name,
        hint:
          d.definition.kind === 'terminal'
            ? 'runs automatically in this terminal'
            : 'opens the app, you paste the prompt',
      })),
      {
        value: MANUAL_CHOICE,
        label: 'None of these, just give me the prompt',
        hint: 'copies the prompt so you can use any tool',
      },
    ],
  });
  if (prompts.isCancel(choice)) throw new CancelledError();
  if (choice === MANUAL_CHOICE) return MANUAL_CHOICE;

  const chosen = detected.find(d => d.definition.id === choice);
  if (!chosen) throw new Error(`Unknown agent choice: ${String(choice)}`);
  if (chosen.detail) {
    prompts.log.info(colors.dim(`Using ${chosen.definition.name} at ${chosen.detail}`));
  }
  return chosen;
}
