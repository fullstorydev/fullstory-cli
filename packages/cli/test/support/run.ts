import { type ChildProcess, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const bin = fileURLToPath(new URL('../../bin/run.js', import.meta.url));

/**
 * Keeps the caller's FULLSTORY_*, agent, CI and NODE_ENV settings, including the CI providers' own
 * markers, from changing results.
 */
export function isolatedEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (
      /^(FULLSTORY_|AI_AGENT$|CLAUDE|CODEX_|CURSOR_|GEMINI_|COPILOT_|OPENCODE|CLINE_ACTIVE$|AUGMENT_AGENT$|ANTIGRAVITY_AGENT$|CI$|GITHUB_ACTIONS$|GITLAB_CI$|CIRCLECI$|BUILDKITE$|JENKINS_URL$|TF_BUILD$|NODE_ENV$|DEBUG$)/.test(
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
export function runCli(
  args: string[],
  env: Record<string, string>,
  stdin?: string,
  nodeArgs: string[] = [],
  options: {
    /** Leaves stdin open, as for a person who hasn't typed anything yet. */
    keepStdinOpen?: boolean;
    onStdout?: ((stdout: string, child: ChildProcess) => void) | undefined;
  } = {},
): Promise<Run> {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [...nodeArgs, bin, ...args], {
      env: { ...isolatedEnv(), NO_COLOR: '1', ...env },
    });
    let stdout = '';
    let stderr = '';
    let approved = false;
    child.stdout.on('data', chunk => {
      stdout += chunk;
      options.onStdout?.(stdout, child);
    });
    child.stderr.on('data', chunk => {
      stderr += chunk;
      const link = /(http:\/\/127\.0\.0\.1:\d+\/oauth\/authorize\S+)/.exec(stderr)?.[1];
      if (link && !approved) {
        approved = true;
        void fetch(link, { redirect: 'follow' });
      }
    });
    if (!options.keepStdinOpen) child.stdin.end(stdin ?? '');
    child.on('close', status => resolve({ status, stdout, stderr }));
  });
}
