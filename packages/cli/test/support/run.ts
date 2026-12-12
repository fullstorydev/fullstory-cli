import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../../bin/run.js', import.meta.url));

/** Keeps the caller's FULLSTORY_*, agent, CI and NODE_ENV settings from changing results. */
export function isolatedEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (
      /^(FULLSTORY_|AI_AGENT$|CLAUDE|CODEX_|CURSOR_|GEMINI_|COPILOT_|OPENCODE|CI$|NODE_ENV$|DEBUG$)/.test(
        name,
      )
    ) {
      delete env[name];
    }
  }
  return env;
}

export interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** The error JSON is the last line of stderr. Progress, like the login link, comes before it. */
export function errorOf(run: Run): { code: string; message: string; hint?: string } {
  return JSON.parse(run.stderr.trim().split('\n').at(-1) ?? '').error;
}

/**
 * Runs the CLI. When it prints a login link, plays the browser: follows the consent redirect
 * back to the CLI, the way a person clicking "Allow" would.
 */
export function runCli(args: string[], env: Record<string, string>, stdin?: string): Promise<Run> {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [bin, ...args], {
      env: { ...isolatedEnv(), NO_COLOR: '1', ...env },
    });
    let stdout = '';
    let stderr = '';
    let approved = false;
    child.stdout.on('data', chunk => {
      stdout += chunk;
    });
    child.stderr.on('data', chunk => {
      stderr += chunk;
      const link = /(http:\/\/127\.0\.0\.1:\d+\/oauth\/authorize\S+)/.exec(stderr)?.[1];
      if (link && !approved) {
        approved = true;
        void fetch(link, { redirect: 'follow' });
      }
    });
    child.stdin.end(stdin ?? '');
    child.on('close', status => resolve({ status, stdout, stderr }));
  });
}
