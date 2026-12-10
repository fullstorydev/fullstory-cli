import type { StepMarker } from './telemetry-marker.ts';

export type AgentKind = 'terminal' | 'app';

export interface DetectedAgent {
  definition: AgentDefinition;
  /** Path to the CLI binary, when one was found. */
  binaryPath?: string | undefined;
  /** macOS app bundle name for GUI agents (e.g. "Cursor"), when the bundle was
   * found, lets us reopen the app for the demo/follow-up hand-off even when
   * there's no CLI launcher (Claude Desktop). */
  macAppName?: string | undefined;
  /** GUI agents only: whether launching this app takes the project directory
   * (Cursor/VS Code/Zed/Windsurf do; Claude Desktop doesn't). Controls whether
   * a reopen passes the folder so it focuses the project vs. a blank window. */
  opensFolder?: boolean | undefined;
  /** Extra detail shown in the picker (e.g. app bundle path). */
  detail?: string | undefined;
}

export interface LaunchContext {
  prompt: string;
  /** Directory of the app being instrumented. */
  cwd: string;
  binaryPath?: string | undefined;
  debug: boolean;
  onEvent?: ((event: string, properties?: Record<string, unknown>) => void) | undefined;
  /** Per-step telemetry the wizard parses out of the terminal agent's stdout
   * (see telemetry-marker.ts). The agent never holds a credential, it only
   * prints markers; the wizard sends the events with its own token. */
  onTelemetry?: ((marker: StepMarker) => void) | undefined;
}

export interface LaunchResult {
  /** 'ran', agent executed to completion here; 'handoff', user finishes in their app. */
  mode: 'ran' | 'handoff';
  exitCode?: number | undefined;
  /** Instructions to show the user after a handoff. */
  followUp?: string[] | undefined;
  /** Handoff only: the install prompt was copied to the clipboard, so later
   * clipboard offers (the demo prompt) must warn before clobbering it. */
  clipboardHoldsPrompt?: boolean | undefined;
}

export interface AgentDefinition {
  id: string;
  name: string;
  kind: AgentKind;
  /** For terminal agents: an honest, verb-phrase description of what the
   * autonomous run auto-approves ("auto-accepting file edits", "…and commands
   * inside its sandbox", …). Shown in the pre-launch confirmation so the user
   * consents to what actually happens, command execution included. */
  autonomy?: string | undefined;
  /** Returns detection info if this agent is installed, else null. */
  detect(): Promise<DetectedAgent | null>;
  launch(ctx: LaunchContext): Promise<LaunchResult>;
}
