import * as prompts from '@clack/prompts';
import colors from 'picocolors';
import { requireBinaryPath, runTerminalAgent, which } from './helpers.ts';
import { makeMarkerLineFilter } from './telemetry-marker.ts';
import type { AgentDefinition, LaunchContext, LaunchResult } from './types.ts';

async function launch(ctx: LaunchContext): Promise<LaunchResult> {
  prompts.log.step('Running the Subtext install with Gemini CLI…');
  prompts.log.info(colors.dim('Gemini is doing the install in this terminal. Progress below.'));

  // -p runs non-interactively. --approval-mode auto_edit auto-approves file
  // edits only, NOT arbitrary shell commands, so an instruction injected via
  // repo/doc content ("run this command") can't reach a shell. (--yolo would
  // auto-approve everything, including command execution.) We pipe stdout
  // (rather than inherit) so the wizard can pull telemetry markers out of the
  // stream; every other line is echoed through with the shared agent-output
  // styling (pink gutter bar).
  const exitCode = await runTerminalAgent({
    binaryPath: requireBinaryPath(ctx.binaryPath),
    args: ['--approval-mode', 'auto_edit', '-p', ctx.prompt],
    cwd: ctx.cwd,
    stdout: 'pipe',
    onStdoutLine: makeMarkerLineFilter(ctx.onTelemetry),
  });
  return { mode: 'ran', exitCode };
}

export const geminiCli: AgentDefinition = {
  id: 'gemini',
  name: 'Gemini CLI',
  kind: 'terminal',
  autonomy: 'auto-accepting file edits (shell commands are not auto-approved)',
  async detect() {
    const binaryPath = await which('gemini');
    if (!binaryPath) return null;
    return { definition: geminiCli, binaryPath, detail: binaryPath };
  },
  launch,
};
