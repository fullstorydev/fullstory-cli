import { type ChildProcess, spawn } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type FakeFullstory, startFakeFullstory } from '../../core/test/support/fake-fullstory.ts';

const bin = fileURLToPath(new URL('../bin/run.js', import.meta.url));

let configDir: string;
let fake: FakeFullstory;

beforeEach(async () => {
  configDir = mkdtempSync(join(tmpdir(), 'fullstory-cli-login-'));
});

afterEach(async () => {
  await fake?.close();
  rmSync(configDir, { recursive: true, force: true });
});

// Keep the caller's FULLSTORY_*, agent, CI and NODE_ENV settings, including the CI providers' own
// markers, from changing the results.
function isolatedEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (
      /^(FULLSTORY_|AI_AGENT$|CLAUDE|CODEX_|CURSOR_|GEMINI_|COPILOT_|OPENCODE|CLINE_ACTIVE$|AUGMENT_AGENT$|ANTIGRAVITY_AGENT$|CI$|GITHUB_ACTIONS$|GITLAB_CI$|CIRCLECI$|BUILDKITE$|JENKINS_URL$|TF_BUILD$|NODE_ENV$)/.test(
        name,
      )
    ) {
      delete env[name];
    }
  }
  return env;
}

/** The error JSON is the last line of stderr. Progress, like the login link, comes before it. */
function errorOf(run: Run): { code: string; message: string; hint?: string } {
  return JSON.parse(run.stderr.trim().split('\n').at(-1) ?? '').error;
}

/**
 * Points config.json into a read-only dir holding `config`, as a dotfiles manager might, so saving
 * it fails. Returns a function that undoes it.
 */
function readOnlyConfig(config: unknown): () => void {
  const readOnly = mkdtempSync(join(tmpdir(), 'fullstory-read-only-'));
  writeFileSync(join(readOnly, 'config.json'), JSON.stringify(config));
  rmSync(join(configDir, 'config.json'), { force: true });
  symlinkSync(join(readOnly, 'config.json'), join(configDir, 'config.json'));
  chmodSync(readOnly, 0o500);
  return () => {
    chmodSync(readOnly, 0o700);
    rmSync(readOnly, { recursive: true, force: true });
  };
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Runs the CLI. When it prints the login link, plays the browser: follows the consent
 * redirect back to the CLI, the way a person clicking "Allow" would.
 */
function fullstory(
  args: string[],
  env: Record<string, string> = {},
  nodeArgs: string[] = [],
  stdin: string | null = '',
  onStdout?: (stdout: string, child: ChildProcess) => void,
): Promise<Run> {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [...nodeArgs, bin, ...args], {
      env: {
        ...isolatedEnv(),
        NO_COLOR: '1',
        FULLSTORY_CONFIG_DIR: configDir,
        FULLSTORY_API_URL: fake.url,
        // Some runs look like a person at a terminal, who would get the update check.
        FULLSTORY_NO_UPDATE_CHECK: '1',
        FULLSTORY_CACHE_DIR: configDir,
        ...env,
      },
    });
    let stdout = '';
    let stderr = '';
    let approved = false;
    child.stdout.on('data', chunk => {
      stdout += chunk;
      onStdout?.(stdout, child);
    });
    child.stderr.on('data', chunk => {
      stderr += chunk;
      const link = /(http:\/\/127\.0\.0\.1:\d+\/oauth\/authorize\S+)/.exec(stderr)?.[1];
      if (link && !approved) {
        approved = true;
        void fetch(link, { redirect: 'follow' });
      }
    });
    // Null keeps stdin open, as for a person who hasn't typed anything yet.
    if (stdin !== null) child.stdin.end(stdin);
    child.on('close', status => resolve({ status, stdout, stderr }));
  });
}

describe('login', () => {
  it('saves the login, readable only by you, and uses the only org by default', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1'] });
    const result = await fullstory(['login', '--no-browser', '--json']);

    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      email: 'ana@example.com',
      orgs: ['o-1-na1'],
      defaultOrg: 'o-1-na1',
      region: 'na1',
      apiUrl: fake.url,
    });
    const credentials = join(configDir, 'credentials.json');
    expect(statSync(credentials).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(join(configDir, 'config.json'), 'utf8'))).toEqual({
      defaultOrg: 'o-1-na1',
    });
  });

  it('creates the config dir on a first login, and logout works without one', async () => {
    fake = await startFakeFullstory();
    const fresh = join(configDir, 'not-yet', 'fullstory');
    const login = await fullstory(['login', '--no-browser'], { FULLSTORY_CONFIG_DIR: fresh });
    expect(login.status).toBe(0);
    expect(statSync(join(fresh, 'credentials.json')).mode & 0o777).toBe(0o600);

    const missing = join(configDir, 'missing');
    const logout = await fullstory(['logout'], { FULLSTORY_CONFIG_DIR: missing });
    expect(logout.status).toBe(0);
    expect(JSON.parse(logout.stdout)).toEqual({ loggedOut: false });
  });

  it('trims spaces around FULLSTORY_API_URL for login, auth status and logout', async () => {
    fake = await startFakeFullstory();
    const padded = { FULLSTORY_API_URL: ` ${fake.url} ` };
    const login = await fullstory(['login', '--no-browser'], padded);
    expect(login.status).toBe(0);
    expect(JSON.parse(login.stdout)).toMatchObject({ apiUrl: fake.url });
    const status = await fullstory(['auth', 'status'], padded);
    expect(status.status).toBe(0);
    expect(JSON.parse(status.stdout).problem).toBeUndefined();
    const logout = await fullstory(['logout'], padded);
    expect(JSON.parse(logout.stdout)).toEqual({ loggedOut: true });
    expect(fake.revoked).toHaveLength(1);
  });

  it("takes the region from the orgs when FULLSTORY_API_URL is set and --region isn't", async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-eu1'] });
    const result = await fullstory(['login', '--no-browser']);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).region).toBe('eu1');
    expect(JSON.parse(readFileSync(join(configDir, 'credentials.json'), 'utf8')).region).toBe(
      'eu1',
    );
  });

  it('exit 2 when --region differs from the orgs, and ends the new login', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-eu1'] });
    const result = await fullstory(['login', '--no-browser', '--region', 'na1']);
    expect(result.status).toBe(2);
    expect(errorOf(result)).toEqual({
      code: 'usage',
      message: 'Your orgs are in eu1, but this login is for na1.',
      hint: 'Run fullstory login --region eu1. Nothing was saved.',
    });
    expect(fake.revoked).toHaveLength(1);
    expect(() => statSync(join(configDir, 'credentials.json'))).toThrow();
  });

  it('with orgs in two regions, takes the region from --region, else --org, else the first org', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-eu1'] });
    const first = await fullstory(['login', '--no-browser']);
    expect(JSON.parse(first.stdout)).toMatchObject({ region: 'na1', defaultOrg: 'o-1-na1' });
    const byOrg = await fullstory(['login', '--no-browser', '--org', 'o-2-eu1']);
    expect(JSON.parse(byOrg.stdout)).toMatchObject({ region: 'eu1', defaultOrg: 'o-2-eu1' });
    const byRegion = await fullstory(['login', '--no-browser', '--region', 'eu1']);
    expect(JSON.parse(byRegion.stdout)).toMatchObject({ region: 'eu1', defaultOrg: 'o-2-eu1' });
  });

  it('exit 2 for --org in another region than --region, and ends the new login', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-eu1'] });
    const result = await fullstory([
      'login',
      '--no-browser',
      '--region',
      'na1',
      '--org',
      'o-2-eu1',
    ]);
    expect(result.status).toBe(2);
    expect(errorOf(result)).toEqual({
      code: 'usage',
      message: 'Org o-2-eu1 is in eu1, but this login is for na1.',
      hint: 'Run fullstory login --region eu1 --org o-2-eu1. Nothing was saved.',
    });
    expect(fake.revoked).toHaveLength(1);
    expect(() => statSync(join(configDir, 'credentials.json'))).toThrow();
  });

  it("offers only orgs in the login's region as the default", async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-eu1', 'o-3-na1'] });
    const atTerminal = [
      '--import',
      fileURLToPath(new URL('./fixtures/person-at-terminal.ts', import.meta.url)),
    ];
    // Down arrow then Enter picks the second org offered.
    const picked = await fullstory(['login', '--no-browser'], {}, atTerminal, '\u001b[B\r');
    expect(picked.status).toBe(0);
    expect(picked.stdout).not.toContain('o-2-eu1');
    expect(JSON.parse(readFileSync(join(configDir, 'config.json'), 'utf8')).defaultOrg).toBe(
      'o-3-na1',
    );
    // Nobody to ask: a previous default in another region isn't kept.
    writeFileSync(join(configDir, 'config.json'), JSON.stringify({ defaultOrg: 'o-2-eu1' }));
    const text = await fullstory(['login', '--no-browser'], { FULLSTORY_OUTPUT: 'text' });
    expect(text.status).toBe(0);
    expect(text.stdout).toContain('Commands need --org with one of o-1-na1, o-3-na1,');
    expect(JSON.parse(readFileSync(join(configDir, 'config.json'), 'utf8'))).toEqual({});
  });

  it('exit 1 without a stack trace when Fullstory refuses to register the CLI', async () => {
    fake = await startFakeFullstory({ registerStatus: 400 });
    const result = await fullstory(['login', '--no-browser']);
    expect(result.status).toBe(1);
    expect(errorOf(result).message).toBe(
      'Fullstory refused to register the CLI. (invalid_client_metadata)',
    );
    expect(result.stderr).not.toMatch(/^\s+at /m);
    expect(() => statSync(join(configDir, 'credentials.json'))).toThrow();
  });

  it('exit 2 for a FULLSTORY_API_URL that is plain http elsewhere, before any request', async () => {
    fake = await startFakeFullstory();
    const result = await fullstory(['login', '--no-browser'], {
      FULLSTORY_API_URL: 'http://api.example.test',
    });
    expect(result.status).toBe(2);
    expect(errorOf(result)).toEqual({
      code: 'usage',
      message: 'FULLSTORY_API_URL must be an https URL.',
      hint: 'Use https://, or http:// only for localhost.',
    });
    expect(fake.userAgents).toEqual({});
  });

  it('says after login when FULLSTORY_API_KEY is set but commands would fail with it', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1'] });
    const result = await fullstory(['login', '--no-browser'], {
      FULLSTORY_API_KEY: 'na1.key',
      FULLSTORY_ORG: 'o-2-eu1',
      FULLSTORY_OUTPUT: 'text',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      'Commands use FULLSTORY_API_KEY until you unset it. Commands would fail: FULLSTORY_ORG is o-2-eu1, in eu1, but the API key is for na1.',
    );
  });

  it('exit 2 for a blank --org before opening the browser', async () => {
    fake = await startFakeFullstory();
    const result = await fullstory(['login', '--no-browser', '--org', ' ']);
    expect(result.status).toBe(2);
    expect(errorOf(result)).toEqual({
      code: 'usage',
      message: 'The org is empty.',
      hint: 'Pass an org ID, or leave out --org.',
    });
    expect(fake.tokenRequests.authorization_code).toBeUndefined();
  });

  it('says after login that a blank FULLSTORY_API_KEY stops commands, as they do', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1'] });
    const result = await fullstory(['login', '--no-browser'], {
      FULLSTORY_API_KEY: '  ',
      FULLSTORY_OUTPUT: 'text',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('The API key is empty. Set a key or unset FULLSTORY_API_KEY.');
  });

  it('treats an empty FULLSTORY_API_KEY as unset in the note after login', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1'] });
    const result = await fullstory(['login', '--no-browser'], {
      FULLSTORY_API_KEY: '',
      FULLSTORY_OUTPUT: 'text',
    });
    expect(result.stdout).toContain('Commands use org o-1-na1 unless you pass --org.');
  });

  it('opens the browser and still prints the link', async () => {
    fake = await startFakeFullstory();
    // Stand-ins for the system's open commands, so no real browser starts.
    const stubs = mkdtempSync(join(tmpdir(), 'fullstory-open-'));
    const opened = join(stubs, 'opened.txt');
    for (const name of ['open', 'xdg-open']) {
      writeFileSync(join(stubs, name), `#!/bin/sh\necho "$1" > '${opened}'\n`, { mode: 0o755 });
    }
    try {
      const result = await fullstory(['login'], { PATH: `${stubs}:${process.env.PATH}` });
      expect(result.status).toBe(0);
      expect(result.stderr).toContain(
        "Opening your browser to log in. If it doesn't open, open this link on this computer:",
      );
      // The open command runs detached, so it can finish after the CLI exits.
      await vi.waitFor(() => expect(readFileSync(opened, 'utf8')).toContain('/oauth/authorize'), {
        timeout: 5_000,
      });
    } finally {
      rmSync(stubs, { recursive: true, force: true });
    }
  });

  it('says to open the link itself with --no-browser', async () => {
    fake = await startFakeFullstory();
    const result = await fullstory(['login', '--no-browser']);
    expect(result.stderr).toContain('Open this link in a browser on this computer to log in:');
    expect(result.stderr).not.toContain("If it doesn't open");
  });

  it('saves no default with several orgs and nobody to ask', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-na1'] });
    const result = await fullstory(['login', '--no-browser']);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).defaultOrg).toBeUndefined();
  });

  it('says how to pick an org when several orgs left no default, in text mode', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-na1'] });
    const result = await fullstory(['login', '--no-browser'], { FULLSTORY_OUTPUT: 'text' });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      'Commands need --org with one of o-1-na1, o-2-na1, or run fullstory login --org <org> to save a default.',
    );
  });

  it('exit 3 for an --org in another region that the login does not include', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1'] });
    const result = await fullstory(['login', '--no-browser', '--org', 'o-9-eu1']);
    expect(result.status).toBe(3);
    expect(errorOf(result).message).toBe("You didn't allow org o-9-eu1 in the browser.");
    expect(fake.revoked).toHaveLength(1);
  });

  it('names only orgs in the login region when --org is not in the login', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-eu1'] });
    const result = await fullstory(['login', '--no-browser', '--org', 'o-9-na1']);
    expect(result.status).toBe(3);
    expect(errorOf(result).hint).toBe(
      'Run fullstory login --org with one of o-1-na1, or allow o-9-na1 in the browser. Nothing was saved.',
    );
  });

  it('takes --org as the default when the login includes it', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-na1'] });
    const result = await fullstory(['login', '--no-browser', '--org', 'o-2-na1']);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).defaultOrg).toBe('o-2-na1');
  });

  it('exit 3 when --org is not in the login', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1'] });
    const result = await fullstory(['login', '--no-browser', '--org', 'o-9-na1']);
    expect(result.status).toBe(3);
    expect(errorOf(result).message).toBe("You didn't allow org o-9-na1 in the browser.");
    expect(errorOf(result).hint).toBe(
      'Run fullstory login --org with one of o-1-na1, or allow o-9-na1 in the browser. Nothing was saved.',
    );
    expect(fake.revoked).toHaveLength(1);
    expect(() => statSync(join(configDir, 'credentials.json'))).toThrow();
  });

  it.each([
    ['is read-only', (readOnly: string) => readOnly],
    ['cannot be created', (readOnly: string) => join(readOnly, 'fullstory')],
  ])('exit 1 before any request when the config dir %s', async (_case, dirIn) => {
    fake = await startFakeFullstory();
    const target = dirIn(configDir);
    chmodSync(configDir, 0o500);
    try {
      const result = await fullstory(['login', '--no-browser'], { FULLSTORY_CONFIG_DIR: target });
      expect(result.status).toBe(1);
      expect(errorOf(result).hint).toBe(`Check that ${target} is writable.`);
      expect(fake.userAgents).toEqual({});
    } finally {
      chmodSync(configDir, 0o700);
    }
  });

  it('exit 2 before opening the browser when config.json is damaged, and keeps it', async () => {
    fake = await startFakeFullstory();
    const configPath = join(configDir, 'config.json');
    writeFileSync(configPath, '{"defaultOrg": "o-1-na1", "other": ');
    const result = await fullstory(['login', '--no-browser']);
    expect(result.status).toBe(2);
    expect(errorOf(result).message).toContain('is not valid JSON');
    expect(result.stderr).not.toContain('/oauth/authorize');
    expect(readFileSync(configPath, 'utf8')).toBe('{"defaultOrg": "o-1-na1", "other": ');
  });

  it('explains an unreachable API with a hint, as JSON or text without a stack trace', async () => {
    fake = await startFakeFullstory();
    const unreachable = fake.url;
    await fake.close();
    const json = await fullstory(['login', '--no-browser'], { FULLSTORY_API_URL: unreachable });
    expect(json.status).toBe(5);
    expect(errorOf(json)).toEqual({
      code: 'retryable',
      message: `Can't reach ${new URL(unreachable).host}.`,
      // The URL came from FULLSTORY_API_URL, so it may just be wrong.
      hint: 'Check FULLSTORY_API_URL and your network connection.',
    });
    const text = await fullstory(['login', '--no-browser'], {
      FULLSTORY_API_URL: unreachable,
      FULLSTORY_OUTPUT: 'text',
    });
    expect(text.status).toBe(5);
    expect(text.stderr).toContain(`Can't reach ${new URL(unreachable).host}.`);
    expect(text.stderr).toContain('Check FULLSTORY_API_URL and your network connection.');
    expect(text.stderr).not.toMatch(/^\s+at /m);
  });

  it('exit 130 on Ctrl-C at the org prompt, and ends the new login', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-na1'] });
    const atTerminal = [
      '--import',
      fileURLToPath(new URL('./fixtures/person-at-terminal.ts', import.meta.url)),
    ];
    const result = await fullstory(['login', '--no-browser'], {}, atTerminal, '\u0003');
    expect(result.status).toBe(130);
    expect(result.stdout).toContain('Which org should commands use by default?');
    expect(fake.revoked).toHaveLength(1);
    expect(() => statSync(join(configDir, 'credentials.json'))).toThrow();
  });

  it('shows org IDs at the prompt with no terminal control codes other than colors', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2\u001b]0;pwned\u0007-na1'] });
    const atTerminal = [
      '--import',
      fileURLToPath(new URL('./fixtures/person-at-terminal.ts', import.meta.url)),
    ];
    const result = await fullstory(['login', '--no-browser'], {}, atTerminal, '\u0003');
    expect(result.status).toBe(130);
    expect(result.stdout).toContain('o-2-na1');
    expect(result.stdout).not.toContain(']0;pwned');
    expect(result.stdout).not.toContain('\u001b]0;pwned');
  });

  it('saves the org picked at the prompt, starting from the previous default', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-na1', 'o-3-na1'] });
    const atTerminal = [
      '--import',
      fileURLToPath(new URL('./fixtures/person-at-terminal.ts', import.meta.url)),
    ];
    await fullstory(['login', '--no-browser', '--org', 'o-2-na1']);
    // Enter keeps the previous default; down arrow then Enter picks the next org.
    const kept = await fullstory(['login', '--no-browser'], {}, atTerminal, '\r');
    expect(kept.status).toBe(0);
    expect(JSON.parse(readFileSync(join(configDir, 'config.json'), 'utf8')).defaultOrg).toBe(
      'o-2-na1',
    );
    const moved = await fullstory(['login', '--no-browser'], {}, atTerminal, '\u001b[B\r');
    expect(moved.status).toBe(0);
    expect(JSON.parse(readFileSync(join(configDir, 'config.json'), 'utf8')).defaultOrg).toBe(
      'o-3-na1',
    );
  });

  it('says commands use FULLSTORY_ORG while it is set', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-na1'] });
    const result = await fullstory(['login', '--no-browser'], {
      FULLSTORY_ORG: 'o-2-na1',
      FULLSTORY_OUTPUT: 'text',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      'Commands use org o-2-na1 from FULLSTORY_ORG until you unset it.',
    );
  });

  it('says FULLSTORY_ORG must change when the login does not include it', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1'] });
    const result = await fullstory(['login', '--no-browser'], {
      FULLSTORY_ORG: 'o-9-na1',
      FULLSTORY_OUTPUT: 'text',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "FULLSTORY_ORG is o-9-na1, which your login doesn't include. Unset it, or set it to one of o-1-na1.",
    );
    expect(result.stdout).not.toContain('Commands use org');
  });

  it('says commands keep using FULLSTORY_API_KEY while it is set', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1'] });
    const result = await fullstory(['login', '--no-browser'], {
      FULLSTORY_API_KEY: 'na1.key',
      FULLSTORY_OUTPUT: 'text',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Commands use FULLSTORY_API_KEY until you unset it.');
    expect(result.stdout).not.toContain('Commands use org');
  });

  it('shows the org prompt without color with --no-color', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-na1'] });
    const atTerminal = [
      '--import',
      fileURLToPath(new URL('./fixtures/person-at-terminal.ts', import.meta.url)),
    ];
    const env = {
      TERM: 'xterm-256color',
      KEEP_COLOR: '1',
      CLACK_URL: import.meta.resolve('@clack/prompts'),
    };
    const colorCode = new RegExp(`${String.fromCharCode(27)}\\[\\d+m`);
    const colored = await fullstory(['login', '--no-browser'], env, atTerminal, '\u0003');
    expect(colored.stdout).toMatch(colorCode);
    const plain = await fullstory(
      ['login', '--no-browser', '--no-color'],
      env,
      [
        ...atTerminal,
        '--import',
        fileURLToPath(new URL('./fixtures/clack-at-load.ts', import.meta.url)),
      ],
      '\u0003',
    );
    expect(plain.stdout).toContain('Which org should commands use by default?');
    expect(plain.stdout).not.toMatch(colorCode);

    // FORCE_COLOR would win over NO_COLOR in the prompt library, so the CLI drops it.
    const forced = await fullstory(
      ['login', '--no-browser', '--no-color'],
      { ...env, FORCE_COLOR: '1' },
      atTerminal,
      '\u0003',
    );
    expect(forced.stdout).toContain('Which org should commands use by default?');
    expect(forced.stdout).not.toMatch(colorCode);
    const { KEEP_COLOR: _keep, ...withNoColor } = env;
    const noColorEnv = await fullstory(
      ['login', '--no-browser'],
      { ...withNoColor, FORCE_COLOR: '1' },
      atTerminal,
      '\u0003',
    );
    expect(noColorEnv.stdout).toContain('Which org should commands use by default?');
    expect(noColorEnv.stdout).not.toMatch(colorCode);
  });

  it('exit 130 on a SIGINT at the org prompt, restoring the cursor and ending the new login', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-na1'] });
    const atTerminal = [
      '--import',
      fileURLToPath(new URL('./fixtures/person-at-terminal.ts', import.meta.url)),
    ];
    let sent = false;
    const result = await fullstory(
      ['login', '--no-browser'],
      {},
      atTerminal,
      null,
      (stdout, child) => {
        if (!sent && stdout.includes('Which org should commands use by default?')) {
          sent = true;
          child.kill('SIGINT');
        }
      },
    );
    expect(result.status).toBe(130);
    const hideCursor = '\u001b[?25l';
    const showCursor = '\u001b[?25h';
    expect(result.stdout.lastIndexOf(showCursor)).toBeGreaterThan(
      result.stdout.lastIndexOf(hideCursor),
    );
    expect(fake.revoked).toHaveLength(1);
    expect(() => statSync(join(configDir, 'credentials.json'))).toThrow();
  });

  it('exit 130 on Ctrl-D at the org prompt, restoring the cursor and ending the new login', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-na1'] });
    const atTerminal = [
      '--import',
      fileURLToPath(new URL('./fixtures/person-at-terminal.ts', import.meta.url)),
    ];
    let sent = false;
    const result = await fullstory(
      ['login', '--no-browser'],
      {},
      atTerminal,
      null,
      (stdout, child) => {
        if (!sent && stdout.includes('Which org should commands use by default?')) {
          sent = true;
          // Ctrl-D, then the end of input.
          child.stdin?.end('\u0004');
        }
      },
    );
    expect(result.status).toBe(130);
    const hideCursor = '\u001b[?25l';
    const showCursor = '\u001b[?25h';
    expect(result.stdout.lastIndexOf(showCursor)).toBeGreaterThan(
      result.stdout.lastIndexOf(hideCursor),
    );
    expect(fake.revoked).toHaveLength(1);
    expect(() => statSync(join(configDir, 'credentials.json'))).toThrow();
  });

  it('exit 130 on a SIGINT after the org prompt, while the previous login is being ended', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-na1'], revokeDelayMs: 10_000 });
    const atTerminal = [
      '--import',
      fileURLToPath(new URL('./fixtures/person-at-terminal.ts', import.meta.url)),
    ];
    await fullstory(['login', '--no-browser', '--org', 'o-1-na1']);
    let sentAt = 0;
    const result = await fullstory(
      ['login', '--no-browser'],
      {},
      atTerminal,
      '\r',
      (stdout, child) => {
        if (!sentAt && stdout.includes('Logged in')) {
          sentAt = Date.now();
          child.kill('SIGINT');
        }
      },
    );
    // Login removes its SIGINT listener once the login is saved, so core handles it at once.
    expect(sentAt).toBeGreaterThan(0);
    expect(result.status).toBe(130);
    expect(Date.now() - sentAt).toBeLessThan(2_000);
  }, 20_000);

  it('exit 130 on Ctrl-C while waiting for the browser, and saves nothing', async () => {
    fake = await startFakeFullstory();
    const child = spawn(process.execPath, [bin, 'login', '--no-browser', '--json'], {
      env: {
        ...isolatedEnv(),
        FULLSTORY_CONFIG_DIR: configDir,
        FULLSTORY_API_URL: fake.url,
        FULLSTORY_NO_UPDATE_CHECK: '1',
        FULLSTORY_CACHE_DIR: configDir,
      },
    });
    let stderr = '';
    child.stderr.on('data', chunk => {
      stderr += chunk;
      if (stderr.includes('/oauth/authorize')) child.kill('SIGINT');
    });
    const status = await new Promise(resolve => child.on('close', resolve));
    expect(status).toBe(130);
    expect(JSON.parse(stderr.trim().split('\n').at(-1) ?? '').error.code).toBe('interrupted');
    expect(fake.tokenRequests.authorization_code).toBeUndefined();
    expect(() => statSync(join(configDir, 'credentials.json'))).toThrow();
  });

  it.each(['json', 'text'])(
    'exit 130 on Ctrl-C while waiting for the login lock, ending the new login (%s)',
    async output => {
      fake = await startFakeFullstory({ orgs: ['o-1-na1'] });
      mkdirSync(configDir, { recursive: true });
      // Another command holds the lock, as during a refresh.
      writeFileSync(join(configDir, 'credentials.lock'), `${process.pid} ${hostname()} refreshing`);
      const child = spawn(process.execPath, [bin, 'login', '--no-browser'], {
        env: {
          ...isolatedEnv(),
          FULLSTORY_OUTPUT: output,
          FULLSTORY_CONFIG_DIR: configDir,
          FULLSTORY_API_URL: fake.url,
          FULLSTORY_NO_UPDATE_CHECK: '1',
          FULLSTORY_CACHE_DIR: configDir,
        },
      });
      let stderr = '';
      let approved = false;
      child.stderr.on('data', chunk => {
        stderr += chunk;
        const link = /(http:\/\/127\.0\.0\.1:\d+\/oauth\/authorize\S+)/.exec(stderr)?.[1];
        if (link && !approved) {
          approved = true;
          void fetch(link, { redirect: 'follow' }).catch(() => {});
        }
      });
      const status = new Promise(resolve => child.on('close', resolve));
      while (!fake.tokenRequests.authorization_code) await sleep(20);
      // Past the code exchange: the login now waits for the lock.
      await sleep(500);
      child.kill('SIGINT');
      expect(await status).toBe(130);
      if (output === 'json') {
        expect(JSON.parse(stderr.trim().split('\n').at(-1) ?? '').error).toEqual({
          code: 'interrupted',
          message: 'Stopped with Ctrl-C.',
        });
      } else {
        // Only a new line after the ^C, as core writes.
        expect(stderr).toMatch(/\/oauth\/authorize\S+\n\n\n$/);
      }
      expect(fake.revoked).toHaveLength(1);
      expect(() => statSync(join(configDir, 'credentials.json'))).toThrow();
    },
  );

  it('ends the previous login on the server when you log in again', async () => {
    fake = await startFakeFullstory();
    await fullstory(['login', '--no-browser']);
    const first = JSON.parse(readFileSync(join(configDir, 'credentials.json'), 'utf8'));
    await fullstory(['login', '--no-browser']);
    expect(fake.revoked).toEqual([first.refreshToken]);
  });

  it("doesn't try to end a previous login that has no refresh token", async () => {
    fake = await startFakeFullstory({ withoutRefreshToken: ['authorization_code'] });
    await fullstory(['login', '--no-browser']);
    const result = await fullstory(['login', '--no-browser']);
    expect(result.status).toBe(0);
    expect(fake.tokenRequests.authorization_code).toBe(2);
    expect(fake.revoked).toEqual([]);
  });

  it("doesn't wait long for the server to end the previous login", async () => {
    fake = await startFakeFullstory({ revokeDelayMs: 10_000 });
    await fullstory(['login', '--no-browser']);
    const started = Date.now();
    const again = await fullstory(['login', '--no-browser'], { FULLSTORY_OUTPUT: 'text' });
    expect(again.status).toBe(0);
    expect(again.stdout).toContain('Logged in as ana@example.com.');
    expect(Date.now() - started).toBeLessThan(8_000);
  }, 20_000);

  it('shows the new login before ending the previous one', async () => {
    fake = await startFakeFullstory({ revokeDelayMs: 10_000 });
    await fullstory(['login', '--no-browser']);
    let shownAt = 0;
    const again = await fullstory(
      ['login', '--no-browser'],
      { FULLSTORY_OUTPUT: 'text' },
      [],
      '',
      stdout => {
        if (!shownAt && stdout.includes('Logged in')) shownAt = Date.now();
      },
    );
    expect(again.status).toBe(0);
    expect(shownAt).toBeGreaterThan(0);
    // Ending the previous login waits up to 3 seconds, after the new login is shown.
    expect(Date.now() - shownAt).toBeGreaterThan(2_000);
  }, 20_000);

  it('keeps the new login and ends the old one when the default org cannot be saved', async () => {
    fake = await startFakeFullstory();
    await fullstory(['login', '--no-browser']);
    const first = JSON.parse(readFileSync(join(configDir, 'credentials.json'), 'utf8'));
    const restore = readOnlyConfig({});
    try {
      const result = await fullstory(['login', '--no-browser']);
      expect(result.status).toBe(1);
      const error = errorOf(result);
      expect(error.message).toBe(
        `Logged in, but couldn't save the default org: Can't write ${join(configDir, 'config.json')} (EACCES).`,
      );
      expect(error.hint).toContain(join(configDir, 'config.json'));
      const second = JSON.parse(readFileSync(join(configDir, 'credentials.json'), 'utf8'));
      expect(second.refreshToken).not.toBe(first.refreshToken);
      expect(fake.revoked).toEqual([first.refreshToken]);
    } finally {
      restore();
    }
  });

  it.each([
    ['as is', 'o-1-na1'],
    ['with spaces around it', ' o-1-na1 '],
  ])(
    'logs in again when config.json cannot be saved but already holds the default org %s',
    async (_case, saved) => {
      fake = await startFakeFullstory();
      await fullstory(['login', '--no-browser']);
      const restore = readOnlyConfig({ defaultOrg: saved });
      try {
        const result = await fullstory(['login', '--no-browser']);
        expect(result.status).toBe(0);
        expect(JSON.parse(result.stdout).defaultOrg).toBe('o-1-na1');
      } finally {
        restore();
      }
    },
  );

  it('logs in when config.json cannot be saved and there is no default org to save', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-na1'] });
    const restore = readOnlyConfig({});
    try {
      const result = await fullstory(['login', '--no-browser']);
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout).defaultOrg).toBeUndefined();
    } finally {
      restore();
    }
  });

  it('keeps the previous default org when nobody can pick one and the new login includes it', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-na1'] });
    writeFileSync(join(configDir, 'config.json'), JSON.stringify({ defaultOrg: 'o-2-na1' }));
    const result = await fullstory(['login', '--no-browser']);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).defaultOrg).toBe('o-2-na1');
    expect(JSON.parse(readFileSync(join(configDir, 'config.json'), 'utf8')).defaultOrg).toBe(
      'o-2-na1',
    );
  });

  it('drops the previous default org when nobody can pick one and the new login lacks it', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-na1'] });
    writeFileSync(join(configDir, 'config.json'), JSON.stringify({ defaultOrg: 'o-9-na1' }));
    const result = await fullstory(['login', '--no-browser']);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).defaultOrg).toBeUndefined();
    expect(
      JSON.parse(readFileSync(join(configDir, 'config.json'), 'utf8')).defaultOrg,
    ).toBeUndefined();
  });

  it('leaves out of the User-Agent what a header cannot hold from AI_AGENT', async () => {
    fake = await startFakeFullstory();
    const result = await fullstory(['login', '--no-browser'], {
      AI_AGENT: '\u30a8\u30fc\u30b8\u30a7\u30f3\u30c8',
    });
    expect(result.status).toBe(0);
    await fullstory(['logout'], { AI_AGENT: 'my agent\u00e9' });
    expect(fake.userAgents['/oauth/token']?.at(-1)).not.toContain('agent/');
    expect(fake.userAgents['/oauth/revoke']?.at(-1)).toMatch(/ agent\/myagent$/);
  });

  it('sends the CLI User-Agent on every login request', async () => {
    fake = await startFakeFullstory();
    await fullstory(['login', '--no-browser']);
    await fullstory(['login', '--no-browser']);
    await fullstory(['logout']);
    const paths = [
      '/.well-known/oauth-protected-resource/mcp/fullstory',
      '/oauth/register',
      '/oauth/token',
      '/oauth/revoke',
    ];
    for (const path of paths) {
      expect(fake.userAgents[path]?.length, path).toBeGreaterThan(0);
      for (const agent of fake.userAgents[path] ?? [])
        expect(agent, path).toMatch(
          new RegExp(`^fullstory-cli/\\S+ node/${process.versions.node} ${process.platform}$`),
        );
    }
  });
});

describe('damaged credentials.json', () => {
  it('lets login replace it', async () => {
    fake = await startFakeFullstory();
    writeFileSync(join(configDir, 'credentials.json'), '{ not json');
    const result = await fullstory(['login', '--no-browser']);
    expect(result.status).toBe(0);
    const saved = JSON.parse(readFileSync(join(configDir, 'credentials.json'), 'utf8'));
    expect(saved.email).toBe('ana@example.com');
    // Nothing to end on the server: the damaged file held no refresh token.
    expect(fake.revoked).toEqual([]);
  });
});

describe('credentials.json is a folder', () => {
  const folderError = () => ({
    code: 'auth',
    message: `${join(configDir, 'credentials.json')} is a folder, not a login file.`,
    hint: 'Move or remove it, then run fullstory login.',
  });

  it('login stops before any request and says to move it', async () => {
    fake = await startFakeFullstory();
    mkdirSync(join(configDir, 'credentials.json'));
    const result = await fullstory(['login', '--no-browser']);
    expect(result.status).toBe(3);
    expect(errorOf(result)).toEqual(folderError());
    expect(fake.userAgents).toEqual({});
  });

  it('commands and auth status say to move it', async () => {
    fake = await startFakeFullstory();
    mkdirSync(join(configDir, 'credentials.json'));
    const command = await fullstory(['sessions', 'list']);
    expect(command.status).toBe(3);
    expect(errorOf(command)).toEqual(folderError());
    const status = await fullstory(['auth', 'status']);
    expect(status.status).toBe(3);
    expect(errorOf(status)).toEqual(folderError());
  });

  it('logout leaves it and says to move it', async () => {
    fake = await startFakeFullstory();
    mkdirSync(join(configDir, 'credentials.json'));
    const result = await fullstory(['logout']);
    expect(result.status).toBe(3);
    expect(errorOf(result)).toEqual(folderError());
    expect(statSync(join(configDir, 'credentials.json')).isDirectory()).toBe(true);
  });
});

describe('credentials.lock is a folder', () => {
  const folderError = () => ({
    code: 'auth',
    message: `${join(configDir, 'credentials.lock')} is a folder, not a lock file.`,
    hint: 'Move or remove it, then run fullstory login.',
  });

  it('login stops before any request and says to move it', async () => {
    fake = await startFakeFullstory();
    mkdirSync(join(configDir, 'credentials.lock'));
    const result = await fullstory(['login', '--no-browser']);
    expect(result.status).toBe(3);
    expect(errorOf(result)).toEqual(folderError());
    expect(fake.userAgents).toEqual({});
  });

  it('commands, auth status and the home page say to move it, even with a current token', async () => {
    fake = await startFakeFullstory();
    await fullstory(['login', '--no-browser']);
    mkdirSync(join(configDir, 'credentials.lock'));
    const command = await fullstory(['sessions', 'list']);
    expect(command.status).toBe(3);
    expect(errorOf(command)).toEqual(folderError());
    const status = await fullstory(['auth', 'status']);
    expect(status.status).toBe(3);
    expect(errorOf(status)).toEqual(folderError());
    const page = await fullstory([], {}, [
      '--import',
      fileURLToPath(new URL('./fixtures/person-at-terminal.ts', import.meta.url)),
    ]);
    expect(page.stdout).toContain(`${folderError().message} ${folderError().hint}`);
  });

  it.each([
    ['a broken link at credentials.lock', 'credentials.lock', 'is not a lock file.'],
    [
      'a folder at its takeover guard',
      'credentials.lock.takeover',
      'is a folder, not a lock file.',
    ],
  ])('login stops before any request for %s', async (_case, name, says) => {
    fake = await startFakeFullstory();
    const path = join(configDir, name);
    if (name === 'credentials.lock') symlinkSync(join(configDir, 'missing'), path);
    else mkdirSync(path);
    const result = await fullstory(['login', '--no-browser']);
    expect(result.status).toBe(3);
    expect(errorOf(result)).toEqual({
      code: 'auth',
      message: `${path} ${says}`,
      hint: 'Move or remove it, then run fullstory login.',
    });
    expect(fake.userAgents).toEqual({});
  });

  it('logout says at once to move it and keeps the login', async () => {
    fake = await startFakeFullstory();
    await fullstory(['login', '--no-browser']);
    mkdirSync(join(configDir, 'credentials.lock'));
    const started = Date.now();
    const result = await fullstory(['logout']);
    expect(result.status).toBe(3);
    expect(errorOf(result)).toEqual(folderError());
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(statSync(join(configDir, 'credentials.json')).isFile()).toBe(true);
  });
});

describe('a login without an email', () => {
  it('leaves the email out of login, auth status and logout', async () => {
    fake = await startFakeFullstory({ withoutEmail: true });
    const text = { FULLSTORY_OUTPUT: 'text' };
    const login = await fullstory(['login', '--no-browser'], text);
    expect(login.status).toBe(0);
    expect(login.stdout).toContain('Logged in.\n');
    const status = await fullstory(['auth', 'status'], text);
    expect(status.stdout.split('\n')[0]).toBe('Logged in (na1).');
    expect((await fullstory(['logout'], text)).stdout).toBe('Logged out.\n');
  });
});

describe('auth status', () => {
  it('describes the saved login without a network call', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-na1'] });
    const before = Date.now();
    await fullstory(['login', '--no-browser', '--org', 'o-2-na1']);
    const after = Date.now();
    await fake.close();

    const result = await fullstory(['auth', 'status']);
    expect(result.status).toBe(0);
    const status = JSON.parse(result.stdout);
    expect(status).toEqual({
      credential: 'login',
      email: 'ana@example.com',
      orgs: ['o-1-na1', 'o-2-na1'],
      defaultOrg: 'o-2-na1',
      region: 'na1',
      apiUrl: fake.url,
      storedIn: join(configDir, 'credentials.json'),
      loggedInAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
    });
    expect(Date.parse(status.loggedInAt)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(status.loggedInAt)).toBeLessThanOrEqual(after);

    const text = await fullstory(['auth', 'status'], { FULLSTORY_OUTPUT: 'text' });
    expect(text.stdout).toBe(
      [
        'Logged in as ana@example.com (na1).',
        'Orgs: o-1-na1, o-2-na1',
        'Commands use org o-2-na1.',
        `Login saved in ${join(configDir, 'credentials.json')}.`,
        '',
      ].join('\n'),
    );
  });

  it('shows the org commands use when FULLSTORY_ORG is empty', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-na1'] });
    await fullstory(['login', '--no-browser', '--org', 'o-2-na1']);
    const result = await fullstory(['auth', 'status'], { FULLSTORY_ORG: '' });
    expect(JSON.parse(result.stdout).defaultOrg).toBe('o-2-na1');
  });

  it('says why there is no default org when FULLSTORY_ORG is outside the login', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1'] });
    await fullstory(['login', '--no-browser']);
    const json = await fullstory(['auth', 'status'], { FULLSTORY_ORG: 'o-9-na1' });
    expect(JSON.parse(json.stdout).defaultOrg).toBeUndefined();
    expect(JSON.parse(json.stdout)).toMatchObject({
      problem: "FULLSTORY_ORG is o-9-na1, which your login doesn't include.",
    });
    const text = await fullstory(['auth', 'status'], {
      FULLSTORY_ORG: 'o-9-na1',
      FULLSTORY_OUTPUT: 'text',
    });
    expect(text.stdout).toContain(
      "No default org. FULLSTORY_ORG is o-9-na1, which your login doesn't include.",
    );
  });

  it('says commands cannot use the login when FULLSTORY_API_URL is another API', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1'] });
    await fullstory(['login', '--no-browser']);
    const reason = `You logged in to ${fake.url}, but FULLSTORY_API_URL is https://api.example.test.`;
    const json = await fullstory(['auth', 'status'], {
      FULLSTORY_API_URL: 'https://api.example.test',
    });
    expect(json.status).toBe(0);
    expect(JSON.parse(json.stdout)).toMatchObject({ problem: reason });
    expect(JSON.parse(json.stdout).defaultOrg).toBeUndefined();
    const text = await fullstory(['auth', 'status'], {
      FULLSTORY_API_URL: 'https://api.example.test',
      FULLSTORY_OUTPUT: 'text',
    });
    expect(text.stdout).toContain(`No default org. ${reason}`);
  });

  it('says commands cannot use the login when FULLSTORY_API_URL is plain http elsewhere', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1'] });
    await fullstory(['login', '--no-browser']);
    const json = await fullstory(['auth', 'status'], { FULLSTORY_API_URL: 'http://example.test' });
    expect(JSON.parse(json.stdout)).toMatchObject({
      problem: 'FULLSTORY_API_URL must be an https URL.',
    });
  });

  it('says why there is no default org when config.json is damaged', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1'] });
    await fullstory(['login', '--no-browser']);
    const configPath = join(configDir, 'config.json');
    writeFileSync(configPath, '{"defaultOrg": ');
    const result = await fullstory(['auth', 'status']);
    expect(result.status).toBe(0);
    const status = JSON.parse(result.stdout);
    expect(status.defaultOrg).toBeUndefined();
    expect(status.problem).toBe(`${configPath} is not valid JSON. Fix or delete it.`);
  });

  it('reports FULLSTORY_API_KEY first', async () => {
    fake = await startFakeFullstory();
    const result = await fullstory(['auth', 'status'], { FULLSTORY_API_KEY: 'eu1.key' });
    expect(JSON.parse(result.stdout)).toEqual({
      credential: 'apiKey',
      source: 'FULLSTORY_API_KEY',
      region: 'eu1',
    });
    const text = await fullstory(['auth', 'status'], {
      FULLSTORY_API_KEY: 'eu1.key',
      FULLSTORY_OUTPUT: 'text',
    });
    expect(text.stdout).toBe('Using the API key in FULLSTORY_API_KEY (eu1).\n');
  });

  it('reports an API key without a region prefix', async () => {
    fake = await startFakeFullstory();
    const result = await fullstory(['auth', 'status'], { FULLSTORY_API_KEY: 'plainkey' });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      credential: 'apiKey',
      source: 'FULLSTORY_API_KEY',
    });
    const text = await fullstory(['auth', 'status'], {
      FULLSTORY_API_KEY: 'plainkey',
      FULLSTORY_OUTPUT: 'text',
    });
    expect(text.stdout).toBe('Using the API key in FULLSTORY_API_KEY.\n');
  });

  it('exit 3 with a hint for a damaged credentials file', async () => {
    fake = await startFakeFullstory();
    writeFileSync(join(configDir, 'credentials.json'), '{');
    const result = await fullstory(['auth', 'status']);
    expect(result.status).toBe(3);
    expect(errorOf(result).hint).toBe('Run fullstory login.');
  });

  it('exit 2 for a blank FULLSTORY_API_KEY, which leaves no credential to describe', async () => {
    fake = await startFakeFullstory();
    const result = await fullstory(['auth', 'status'], { FULLSTORY_API_KEY: '  ' });
    expect(result.status).toBe(2);
    expect(errorOf(result)).toEqual({
      code: 'usage',
      message: 'The API key is empty.',
      hint: 'Set a key or unset FULLSTORY_API_KEY.',
    });
  });

  it.each([
    [
      'FULLSTORY_API_URL is plain http elsewhere',
      { FULLSTORY_API_URL: 'http://example.test' },
      'FULLSTORY_API_URL must be an https URL.',
    ],
    ['FULLSTORY_ORG is only spaces', { FULLSTORY_ORG: '  ' }, 'FULLSTORY_ORG is blank.'],
    [
      'FULLSTORY_ORG is in another region',
      { FULLSTORY_ORG: 'o-1-eu1' },
      'FULLSTORY_ORG is o-1-eu1, in eu1, but the API key is for na1.',
    ],
  ])('with an API key, says why commands would fail when %s', async (_name, env, problem) => {
    fake = await startFakeFullstory();
    const all = { FULLSTORY_API_KEY: 'na1.key', ...env };
    const json = await fullstory(['auth', 'status'], all);
    expect(json.status).toBe(0);
    expect(JSON.parse(json.stdout)).toEqual({
      credential: 'apiKey',
      source: 'FULLSTORY_API_KEY',
      region: 'na1',
      problem,
    });
    const text = await fullstory(['auth', 'status'], { ...all, FULLSTORY_OUTPUT: 'text' });
    expect(text.stdout).toBe(
      `Using the API key in FULLSTORY_API_KEY (na1).\nCommands would fail: ${problem}\n`,
    );
    expect((await fullstory(['sessions', 'list'], all)).status).toBe(2);
  });

  it('with an API key, names the org from FULLSTORY_ORG', async () => {
    fake = await startFakeFullstory();
    const env = { FULLSTORY_API_KEY: 'na1.key', FULLSTORY_ORG: 'o-5-na1' };
    const json = await fullstory(['auth', 'status'], env);
    expect(JSON.parse(json.stdout)).toEqual({
      credential: 'apiKey',
      source: 'FULLSTORY_API_KEY',
      region: 'na1',
      org: 'o-5-na1',
    });
    const text = await fullstory(['auth', 'status'], { ...env, FULLSTORY_OUTPUT: 'text' });
    expect(text.stdout).toBe(
      'Using the API key in FULLSTORY_API_KEY (na1).\nCommands use org o-5-na1.\n',
    );
  });

  it('exit 2 when the org is in another region than the login, as with orgs in two regions', async () => {
    // The login takes its region from the first org.
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-eu1'] });
    await fullstory(['login', '--no-browser']);
    const result = await fullstory(['sessions', 'list'], { FULLSTORY_ORG: 'o-2-eu1' });
    expect(result.status).toBe(2);
    expect(errorOf(result)).toEqual({
      code: 'usage',
      message: 'Your login is for na1, but org o-2-eu1 is in eu1.',
      hint: 'Use an org in na1, or credentials from eu1.',
    });
  });

  it('says why there is no default org when it is in another region than the login', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-eu1'] });
    await fullstory(['login', '--no-browser']);
    const byEnv = await fullstory(['auth', 'status'], { FULLSTORY_ORG: 'o-2-eu1' });
    expect(byEnv.status).toBe(0);
    expect(JSON.parse(byEnv.stdout)).toMatchObject({
      problem: 'FULLSTORY_ORG is o-2-eu1, in eu1, but your login is for na1.',
    });
    expect(JSON.parse(byEnv.stdout).defaultOrg).toBeUndefined();
    writeFileSync(join(configDir, 'config.json'), JSON.stringify({ defaultOrg: 'o-2-eu1' }));
    const byConfig = await fullstory(['auth', 'status'], { FULLSTORY_OUTPUT: 'text' });
    expect(byConfig.stdout).toContain(
      'No default org. The saved default org o-2-eu1 is in eu1, but your login is for na1.',
    );
  });

  it("says the org is the login's only one when no default is saved and it is in another region", async () => {
    fake = await startFakeFullstory({ orgs: ['o-2-eu1'] });
    await fullstory(['login', '--no-browser']);
    // A login for na1 whose only org is in eu1, as when a refresh drops the org in na1.
    const path = join(configDir, 'credentials.json');
    writeFileSync(
      path,
      JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), region: 'na1' }),
    );
    rmSync(join(configDir, 'config.json'), { force: true });
    const status = await fullstory(['auth', 'status'], { FULLSTORY_OUTPUT: 'text' });
    expect(status.stdout).toContain(
      "No default org. Your login's only org o-2-eu1 is in eu1, but your login is for na1.",
    );
    const command = await fullstory(['sessions', 'list']);
    expect(command.status).toBe(2);
    expect(errorOf(command).hint).toBe('Run fullstory login --region eu1.');
  });

  it('names FULLSTORY_ORG after login when it is in another region than the login', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-eu1'] });
    const result = await fullstory(['login', '--no-browser'], {
      FULLSTORY_ORG: 'o-2-eu1',
      FULLSTORY_OUTPUT: 'text',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      'FULLSTORY_ORG is o-2-eu1, in eu1, but your login is for na1. Unset it, or set it to one of o-1-na1.',
    );
  });

  it('exit 3 when not logged in', async () => {
    fake = await startFakeFullstory();
    const result = await fullstory(['auth', 'status']);
    expect(result.status).toBe(3);
    expect(errorOf(result).code).toBe('auth');
  });
});

describe('auth status, the home page and commands agree', () => {
  const atTerminal = [
    '--import',
    fileURLToPath(new URL('./fixtures/person-at-terminal.ts', import.meta.url)),
  ];

  interface Setup {
    /** The orgs the login allows; no login when missing. */
    orgs?: string[];
    env?: Record<string, string>;
    configJson?: string;
    /** The org every screen and the command should land on, or none when commands stop. */
    org?: string;
  }

  // Whatever org auth status names, the home page and the line after login name too, and a command
  // gets past choosing it.
  it.each<[string, Setup]>([
    ['one org', { orgs: ['o-1-na1'], org: 'o-1-na1' }],
    ['several orgs and no default', { orgs: ['o-1-na1', 'o-2-na1'] }],
    [
      'FULLSTORY_ORG',
      { orgs: ['o-1-na1', 'o-2-na1'], env: { FULLSTORY_ORG: 'o-2-na1' }, org: 'o-2-na1' },
    ],
    ['a blank FULLSTORY_ORG', { orgs: ['o-1-na1'], env: { FULLSTORY_ORG: '  ' } }],
    ['FULLSTORY_ORG outside the login', { orgs: ['o-1-na1'], env: { FULLSTORY_ORG: 'o-9-na1' } }],
    [
      'FULLSTORY_ORG in another region',
      { orgs: ['o-1-na1', 'o-2-eu1'], env: { FULLSTORY_ORG: 'o-2-eu1' } },
    ],
    ['a damaged config.json', { orgs: ['o-1-na1'], configJson: '{' }],
    ['another API', { orgs: ['o-1-na1'], env: { FULLSTORY_API_URL: 'https://api.example.test' } }],
    [
      'plain http elsewhere',
      { orgs: ['o-1-na1'], env: { FULLSTORY_API_URL: 'http://api.example.test' } },
    ],
    ['a blank API key', { orgs: ['o-1-na1'], env: { FULLSTORY_API_KEY: '  ' } }],
    ['an empty API key', { orgs: ['o-1-na1'], env: { FULLSTORY_API_KEY: '' }, org: 'o-1-na1' }],
    ['an empty FULLSTORY_ORG', { orgs: ['o-1-na1'], env: { FULLSTORY_ORG: '' }, org: 'o-1-na1' }],
    [
      'an API key and FULLSTORY_ORG',
      { env: { FULLSTORY_API_KEY: 'na1.key', FULLSTORY_ORG: 'o-5-na1' }, org: 'o-5-na1' },
    ],
    [
      'an API key and an org in another region',
      { env: { FULLSTORY_API_KEY: 'na1.key', FULLSTORY_ORG: 'o-5-eu1' } },
    ],
    [
      'an API key and plain http elsewhere',
      { env: { FULLSTORY_API_KEY: 'na1.key', FULLSTORY_API_URL: 'http://api.example.test' } },
    ],
  ])('with %s', async (_name, { orgs, env = {}, configJson, org }) => {
    fake = await startFakeFullstory(orgs ? { orgs } : {});
    if (orgs) {
      expect((await fullstory(['login', '--no-browser', '--org', orgs[0] ?? ''])).status).toBe(0);
      // Only the first org is saved as the default; drop it when the login has several.
      if (orgs.length > 1) writeFileSync(join(configDir, 'config.json'), '{}');
    }
    if (configJson) writeFileSync(join(configDir, 'config.json'), configJson);

    // auth status fails only when there is no credential to describe, as with a blank key.
    const status = await fullstory(['auth', 'status'], env);
    const described = status.status === 0 ? JSON.parse(status.stdout) : undefined;
    if (!described) expect(status.status).toBe(2);
    expect(described?.defaultOrg ?? described?.org).toBe(org);
    const page = await fullstory([], env, atTerminal);
    const command = await fullstory(['sessions', 'list'], env);
    // The line after a new login, unless FULLSTORY_API_URL points at another API than the fake.
    const relogin = env.FULLSTORY_API_URL
      ? undefined
      : await fullstory(['login', '--no-browser'], { ...env, FULLSTORY_OUTPUT: 'text' });
    const lines = relogin?.stdout.split('\n') ?? [];
    const line = lines[lines.findIndex(text => text.startsWith('Logged in')) + 1];
    if (relogin?.status === 0 && org) {
      expect(line).toMatch(
        env.FULLSTORY_API_KEY
          ? /^Commands use FULLSTORY_API_KEY until you unset it\.$/
          : new RegExp(`^Commands use org ${org}\\b`),
      );
    } else if (relogin?.status === 0) {
      expect(line).not.toMatch(/^Commands use (org |FULLSTORY_API_KEY until you unset it\.$)/);
    } else if (relogin) {
      expect(relogin.status).toBe(2);
    }
    if (org) {
      expect(page.stdout).toContain(`org ${org}`);
      // Past the org checks, the placeholder command stops as not implemented.
      expect(errorOf(command).message).toBe('"sessions list" is not implemented yet.');
    } else {
      if (described) expect(described.problem).toEqual(expect.any(String));
      expect(page.stdout).not.toContain('· org ');
      expect([2, 3]).toContain(command.status);
    }
  });
});

describe('home page', () => {
  const atTerminal = [
    '--import',
    fileURLToPath(new URL('./fixtures/person-at-terminal.ts', import.meta.url)),
  ];

  it('is only for a person: a pipe, an agent or JSON output gets the standard help', async () => {
    fake = await startFakeFullstory();
    const runs = [
      await fullstory([]),
      await fullstory([], { CLAUDECODE: '1' }, atTerminal),
      await fullstory([], { FULLSTORY_OUTPUT: 'json' }, atTerminal),
    ];
    for (const run of runs) {
      expect(run.status).toBe(0);
      expect(run.stdout).toContain('USAGE');
      expect(run.stdout).not.toContain('Get started');
    }
    const person = await fullstory([], {}, atTerminal);
    expect(person.stdout).toContain('Get started');
    expect(person.stdout).not.toContain('USAGE');
  });

  it('shows the org commands use, the same way auth status does', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-na1'] });
    await fullstory(['login', '--no-browser', '--org', 'o-2-na1']);
    const empty = await fullstory([], { FULLSTORY_ORG: '' }, atTerminal);
    expect(empty.stdout).toContain('ana@example.com · org o-2-na1 (2 orgs)');
    const outside = await fullstory([], { FULLSTORY_ORG: 'o-9-na1' }, atTerminal);
    expect(outside.stdout).toContain('ana@example.com');
    expect(outside.stdout).not.toContain('o-9-na1');
  });

  it('shows no org in another region than the credential, since commands fail then', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-eu1'] });
    await fullstory(['login', '--no-browser']);
    const login = await fullstory([], { FULLSTORY_ORG: 'o-2-eu1' }, atTerminal);
    expect(login.stdout).toContain('ana@example.com');
    expect(login.stdout).not.toContain('o-2-eu1');
    const key = await fullstory(
      [],
      { FULLSTORY_API_KEY: 'na1.key', FULLSTORY_ORG: 'o-1-eu1' },
      atTerminal,
    );
    expect(key.stdout).toContain('API key from FULLSTORY_API_KEY');
    expect(key.stdout).not.toContain('o-1-eu1');
  });

  it('counts only the orgs in the login region', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-eu1', 'o-3-na1'] });
    await fullstory(['login', '--no-browser', '--org', 'o-1-na1']);
    const page = await fullstory([], {}, atTerminal);
    expect(page.stdout).toContain('ana@example.com · org o-1-na1 (2 orgs)');
  });

  it('shows no org when FULLSTORY_API_URL is another API, since commands fail then', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1'] });
    await fullstory(['login', '--no-browser']);
    const page = await fullstory([], { FULLSTORY_API_URL: 'https://api.example.test' }, atTerminal);
    expect(page.stdout).toContain('ana@example.com');
    expect(page.stdout).not.toContain('org o-1-na1');
  });

  it('shows no org when config.json is damaged, since commands fail then', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1'] });
    await fullstory(['login', '--no-browser']);
    writeFileSync(join(configDir, 'config.json'), '{');
    const page = await fullstory([], {}, atTerminal);
    expect(page.stdout).toContain('ana@example.com');
    expect(page.stdout).not.toContain('o-1-na1');
  });

  it('treats a damaged credentials.json as no login', async () => {
    fake = await startFakeFullstory();
    writeFileSync(join(configDir, 'credentials.json'), '{ not json');
    const page = await fullstory([], {}, atTerminal);
    expect(page.status).toBe(0);
    expect(page.stdout).toContain('Get started');
    expect(page.stderr).toBe('');
  });

  it('says to move a folder at credentials.json, since login would refuse', async () => {
    fake = await startFakeFullstory();
    mkdirSync(join(configDir, 'credentials.json'));
    const page = await fullstory([], {}, atTerminal);
    expect(page.status).toBe(0);
    expect(page.stdout).toContain(
      `${join(configDir, 'credentials.json')} is a folder, not a login file. Move or remove it, then run fullstory login.`,
    );
    expect(page.stdout).not.toContain('Get started');
  });

  it('ignores a blank FULLSTORY_API_KEY, as commands refuse it', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1'] });
    await fullstory(['login', '--no-browser']);
    const page = await fullstory([], { FULLSTORY_API_KEY: ' ' }, atTerminal);
    expect(page.stdout).not.toContain('API key from FULLSTORY_API_KEY');
  });

  it("shows FULLSTORY_ORG, not the login's org, when an API key is set", async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-na1'] });
    await fullstory(['login', '--no-browser', '--org', 'o-1-na1']);
    const keyOnly = await fullstory([], { FULLSTORY_API_KEY: 'na1.key' }, atTerminal);
    expect(keyOnly.stdout).toContain('API key from FULLSTORY_API_KEY');
    expect(keyOnly.stdout).not.toContain('o-1-na1');
    const withOrg = await fullstory(
      [],
      { FULLSTORY_API_KEY: 'na1.key', FULLSTORY_ORG: 'o-5-na1' },
      atTerminal,
    );
    expect(withOrg.stdout).toContain('API key from FULLSTORY_API_KEY · org o-5-na1');
    expect(withOrg.stdout).not.toContain('2 orgs');
  });

  it('shows no org for an API key when FULLSTORY_API_URL is plain http, since commands fail then', async () => {
    fake = await startFakeFullstory();
    const page = await fullstory(
      [],
      {
        FULLSTORY_API_KEY: 'na1.key',
        FULLSTORY_ORG: 'o-5-na1',
        FULLSTORY_API_URL: 'http://api.example.test',
      },
      atTerminal,
    );
    expect(page.stdout).toContain('API key from FULLSTORY_API_KEY');
    expect(page.stdout).not.toContain('o-5-na1');
  });
});

describe('logout', () => {
  it("doesn't warn about a blank default org in a config.json it can't save", async () => {
    fake = await startFakeFullstory();
    const restore = readOnlyConfig({ defaultOrg: '  ' });
    try {
      const result = await fullstory(['logout'], { FULLSTORY_OUTPUT: 'text' });
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('Not logged in.\n');
      expect(result.stderr).toBe('');
    } finally {
      restore();
    }
  });

  it.each([
    ['is read-only', (readOnly: string) => readOnly],
    ['cannot be created', (readOnly: string) => join(readOnly, 'fullstory')],
  ])('says not logged in when there is no login and the config dir %s', async (_case, dirIn) => {
    fake = await startFakeFullstory();
    const target = dirIn(configDir);
    chmodSync(configDir, 0o500);
    try {
      const result = await fullstory(['logout'], {
        FULLSTORY_CONFIG_DIR: target,
        FULLSTORY_OUTPUT: 'text',
      });
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('Not logged in.\n');
      expect(result.stderr).toBe('');
    } finally {
      chmodSync(configDir, 0o700);
    }
  });

  it('ends the login on the server and removes it and the default org', async () => {
    fake = await startFakeFullstory();
    await fullstory(['login', '--no-browser']);
    const saved = JSON.parse(readFileSync(join(configDir, 'credentials.json'), 'utf8'));

    const result = await fullstory(['logout']);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ loggedOut: true });
    expect(fake.revoked).toEqual([saved.refreshToken]);
    expect(() => statSync(join(configDir, 'credentials.json'))).toThrow();
    expect(JSON.parse(readFileSync(join(configDir, 'config.json'), 'utf8'))).toEqual({});
  });

  it('waits for a refresh in progress, then removes the login it saved', async () => {
    fake = await startFakeFullstory();
    await fullstory(['login', '--no-browser']);
    const credentials = join(configDir, 'credentials.json');
    const saved = JSON.parse(readFileSync(credentials, 'utf8'));
    const lockPath = join(configDir, 'credentials.lock');
    writeFileSync(lockPath, `${process.pid} ${hostname()} refreshing`);

    const logout = fullstory(['logout']);
    // The refresh finishes: it saves a new refresh token and releases the lock.
    await new Promise(resolve => setTimeout(resolve, 500));
    writeFileSync(credentials, JSON.stringify({ ...saved, refreshToken: 'refreshed' }));
    rmSync(lockPath);

    const result = await logout;
    expect(result.status).toBe(0);
    expect(fake.revoked).toEqual(['refreshed']);
    expect(() => statSync(credentials)).toThrow();
  });

  it('removes the login and warns when the server cannot end it', async () => {
    fake = await startFakeFullstory();
    await fullstory(['login', '--no-browser']);
    const url = fake.url;
    await fake.close();
    const result = await fullstory(['logout'], { FULLSTORY_API_URL: url });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ loggedOut: true });
    expect(result.stderr).toContain("Removed the login here, but couldn't end it on the server");
    expect(() => statSync(join(configDir, 'credentials.json'))).toThrow();
    expect(JSON.parse(readFileSync(join(configDir, 'config.json'), 'utf8'))).toEqual({});
  });

  it("doesn't wait long for the server to end the login", async () => {
    fake = await startFakeFullstory({ revokeDelayMs: 10_000 });
    await fullstory(['login', '--no-browser']);
    const started = Date.now();
    const result = await fullstory(['logout']);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("Removed the login here, but couldn't end it on the server");
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(() => statSync(join(configDir, 'credentials.json'))).toThrow();
  }, 20_000);

  it('removes a damaged login and warns that the server still has it', async () => {
    fake = await startFakeFullstory();
    writeFileSync(join(configDir, 'credentials.json'), '{ not json');
    writeFileSync(join(configDir, 'config.json'), JSON.stringify({ defaultOrg: 'o-1-na1' }));
    const result = await fullstory(['logout']);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ loggedOut: true });
    // oclif wraps a long warning onto lines that start with ›.
    expect(result.stderr.replace(/\s*\n\s*›\s*/g, ' ')).toContain(
      "Removed the saved login, but it was damaged, so it couldn't be ended on the server. It stops working within 30 days.",
    );
    expect(() => statSync(join(configDir, 'credentials.json'))).toThrow();
    expect(JSON.parse(readFileSync(join(configDir, 'config.json'), 'utf8'))).toEqual({});
  });

  it('removes a default org left behind by an earlier logout', async () => {
    fake = await startFakeFullstory();
    writeFileSync(join(configDir, 'config.json'), JSON.stringify({ defaultOrg: 'o-1-na1' }));
    const result = await fullstory(['logout'], { FULLSTORY_OUTPUT: 'text' });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('Not logged in.\n');
    expect(JSON.parse(readFileSync(join(configDir, 'config.json'), 'utf8'))).toEqual({});
  });

  it('says nobody was logged in when a leftover default org cannot be removed', async () => {
    fake = await startFakeFullstory();
    writeFileSync(join(configDir, 'config.json'), '{"defaultOrg": ');
    const result = await fullstory(['logout'], { FULLSTORY_OUTPUT: 'text' });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('Not logged in.\n');
    expect(result.stderr.replace(/\s*\n\s*›\s*/g, ' ')).toContain(
      "Not logged in, but couldn't remove the default org:",
    );
  });

  it('logs out and warns when config.json cannot be saved', async () => {
    fake = await startFakeFullstory();
    await fullstory(['login', '--no-browser']);
    const restore = readOnlyConfig({ defaultOrg: 'o-1-na1' });
    try {
      const result = await fullstory(['logout']);
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ loggedOut: true });
      // oclif wraps a long warning onto lines that start with ›, anywhere, even inside a path.
      const flat = (text: string) => text.replace(/\s|›/g, '');
      expect(flat(result.stderr)).toContain(
        flat(
          `Logged out, but couldn't remove the default org: Can't write ${join(configDir, 'config.json')} (EACCES).`,
        ),
      );
      expect(fake.revoked).toHaveLength(1);
      expect(() => statSync(join(configDir, 'credentials.json'))).toThrow();
    } finally {
      restore();
    }
  });

  it('logs out and warns when config.json cannot be read', async () => {
    fake = await startFakeFullstory();
    await fullstory(['login', '--no-browser']);
    writeFileSync(join(configDir, 'config.json'), '{"defaultOrg": "o-1-na1", ');
    const result = await fullstory(['logout']);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ loggedOut: true });
    expect(result.stderr).toContain("Logged out, but couldn't remove the default org:");
    // The read error names the file, so the warning shouldn't name it again.
    const warning = result.stderr.replace(/\s*\n\s*›\s*/g, '');
    expect(warning.split(join(configDir, 'config.json'))).toHaveLength(2);
    expect(() => statSync(join(configDir, 'credentials.json'))).toThrow();
  });

  it('logs out without the server when the login has no refresh token', async () => {
    fake = await startFakeFullstory({ withoutRefreshToken: ['authorization_code'] });
    await fullstory(['login', '--no-browser']);
    const result = await fullstory(['logout']);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ loggedOut: true });
    expect(fake.revoked).toEqual([]);
    expect(() => statSync(join(configDir, 'credentials.json'))).toThrow();
  });

  it('says what it did in text mode', async () => {
    fake = await startFakeFullstory();
    const text = { FULLSTORY_OUTPUT: 'text' };
    await fullstory(['login', '--no-browser']);
    expect((await fullstory(['logout'], text)).stdout).toBe('Logged out ana@example.com.\n');
    expect((await fullstory(['logout'], text)).stdout).toBe('Not logged in.\n');
    writeFileSync(join(configDir, 'credentials.json'), '{ not json');
    expect((await fullstory(['logout'], text)).stdout).toBe('Logged out.\n');
  });

  it('succeeds when already logged out', async () => {
    fake = await startFakeFullstory();
    const result = await fullstory(['logout']);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ loggedOut: false });
  });
});

describe('org-scoped commands with a login', () => {
  it('exit 3 for an org the login does not include', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1'] });
    await fullstory(['login', '--no-browser']);
    const result = await fullstory(['sessions', 'list', '--org', 'o-9-na1']);
    expect(result.status).toBe(3);
    expect(errorOf(result).message).toBe("Your login doesn't include org o-9-na1.");
  });

  it('exit 2 when the login has several orgs and none is the default', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-na1'] });
    await fullstory(['login', '--no-browser']);
    const result = await fullstory(['sessions', 'list']);
    expect(result.status).toBe(2);
    expect(errorOf(result).message).toBe('Several orgs are available: o-1-na1, o-2-na1.');
    expect(errorOf(result).hint).toBe('Pass --org or set FULLSTORY_ORG to one of them.');
  });

  it('only offers orgs in the login region', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-eu1', 'o-3-na1'] });
    await fullstory(['login', '--no-browser']);
    const several = await fullstory(['sessions', 'list']);
    expect(several.status).toBe(2);
    expect(errorOf(several).message).toBe('Several orgs are available: o-1-na1, o-3-na1.');
    const outside = await fullstory(['sessions', 'list', '--org', 'o-9-na1']);
    expect(outside.status).toBe(3);
    expect(errorOf(outside).hint).toBe(
      'Use one of o-1-na1, o-3-na1, or run fullstory login and allow o-9-na1.',
    );
  });

  it('names every org when none is in the login region, as with a hand-edited login', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1'] });
    await fullstory(['login', '--no-browser']);
    const path = join(configDir, 'credentials.json');
    writeFileSync(
      path,
      JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), region: 'eu1' }),
    );
    const result = await fullstory(['sessions', 'list', '--org', 'o-9-na1']);
    expect(result.status).toBe(3);
    expect(errorOf(result).hint).toBe(
      'Use one of o-1-na1, or run fullstory login and allow o-9-na1.',
    );
  });

  it('exit 2 when config.json is damaged, even with --org', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1'] });
    await fullstory(['login', '--no-browser']);
    const configPath = join(configDir, 'config.json');
    writeFileSync(configPath, '{"defaultOrg": ');
    for (const args of [[], ['--org', 'o-1-na1']]) {
      const result = await fullstory(['sessions', 'list', ...args]);
      expect(result.status).toBe(2);
      expect(errorOf(result).message).toBe(`${configPath} is not valid JSON. Fix or delete it.`);
    }
  });

  it('exit 2 when FULLSTORY_API_URL points somewhere other than the login', async () => {
    fake = await startFakeFullstory();
    await fullstory(['login', '--no-browser']);
    const result = await fullstory(['sessions', 'list'], {
      FULLSTORY_API_URL: 'https://api.example.test',
    });
    expect(result.status).toBe(2);
    expect(errorOf(result).message).toBe(
      `You logged in to ${fake.url}, but FULLSTORY_API_URL is https://api.example.test.`,
    );
  });

  it('exit 3 with a damaged credentials file', async () => {
    fake = await startFakeFullstory();
    writeFileSync(join(configDir, 'credentials.json'), '{}');
    const result = await fullstory(['sessions', 'list']);
    expect(result.status).toBe(3);
    expect(errorOf(result).hint).toBe('Run fullstory login.');
    expect(errorOf(result).message).not.toContain('Run login again');
  });
});
