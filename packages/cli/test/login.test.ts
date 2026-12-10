import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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

function isolatedEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (
      /^(FULLSTORY_|AI_AGENT$|CLAUDE|CODEX_|CURSOR_|GEMINI_|COPILOT_|OPENCODE|CI$|NODE_ENV$)/.test(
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

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Runs the CLI. When it prints the login link, plays the browser: follows the consent
 * redirect back to the CLI, the way a person clicking "Allow" would.
 */
function fullstory(args: string[], env: Record<string, string> = {}): Promise<Run> {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [bin, ...args], {
      env: {
        ...isolatedEnv(),
        NO_COLOR: '1',
        FULLSTORY_CONFIG_DIR: configDir,
        FULLSTORY_API_URL: fake.url,
        ...env,
      },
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

  it('saves no default with several orgs and nobody to ask', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-na1'] });
    const result = await fullstory(['login', '--no-browser']);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).defaultOrg).toBeUndefined();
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
    expect(fake.revoked).toHaveLength(1);
    expect(() => statSync(join(configDir, 'credentials.json'))).toThrow();
  });

  it('ends the previous login on the server when you log in again', async () => {
    fake = await startFakeFullstory();
    await fullstory(['login', '--no-browser']);
    const first = JSON.parse(readFileSync(join(configDir, 'credentials.json'), 'utf8'));
    await fullstory(['login', '--no-browser']);
    expect(fake.revoked).toEqual([first.refreshToken]);
  });
});

describe('auth status', () => {
  it('describes the saved login without a network call', async () => {
    fake = await startFakeFullstory({ orgs: ['o-1-na1', 'o-2-na1'] });
    await fullstory(['login', '--no-browser', '--org', 'o-2-na1']);
    await fake.close();

    const result = await fullstory(['auth', 'status']);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      credential: 'login',
      email: 'ana@example.com',
      orgs: ['o-1-na1', 'o-2-na1'],
      defaultOrg: 'o-2-na1',
      region: 'na1',
    });
  });

  it('reports FULLSTORY_API_KEY first', async () => {
    fake = await startFakeFullstory();
    const result = await fullstory(['auth', 'status'], { FULLSTORY_API_KEY: 'eu1.key' });
    expect(JSON.parse(result.stdout)).toEqual({
      credential: 'apiKey',
      source: 'FULLSTORY_API_KEY',
      region: 'eu1',
    });
  });

  it('exit 3 when not logged in', async () => {
    fake = await startFakeFullstory();
    const result = await fullstory(['auth', 'status']);
    expect(result.status).toBe(3);
    expect(errorOf(result).code).toBe('auth');
  });
});

describe('logout', () => {
  it('ends the login on the server and removes it', async () => {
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

  it('exit 2 when FULLSTORY_API_URL points somewhere other than the login', async () => {
    fake = await startFakeFullstory();
    await fullstory(['login', '--no-browser']);
    const result = await fullstory(['sessions', 'list'], {
      FULLSTORY_API_URL: 'https://api.example.test',
    });
    expect(result.status).toBe(2);
  });

  it('exit 3 with a damaged credentials file', async () => {
    fake = await startFakeFullstory();
    writeFileSync(join(configDir, 'credentials.json'), '{}');
    const result = await fullstory(['sessions', 'list']);
    expect(result.status).toBe(3);
    expect(errorOf(result).message).toContain('Run login again.');
  });
});
