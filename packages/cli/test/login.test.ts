import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type FakeFullstory, startFakeFullstory } from '../../core/test/support/fake-fullstory.ts';
import { errorOf, type Run, runCli } from './support/run.ts';

let configDir: string;
let fake: FakeFullstory;

beforeEach(async () => {
  configDir = mkdtempSync(join(tmpdir(), 'fullstory-cli-login-'));
});

afterEach(async () => {
  await fake?.close();
  rmSync(configDir, { recursive: true, force: true });
});

function fullstory(args: string[], env: Record<string, string> = {}): Promise<Run> {
  return runCli(args, { FULLSTORY_CONFIG_DIR: configDir, FULLSTORY_API_URL: fake.url, ...env });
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
    const result = await fullstory(['sessions', 'list', '--segment', 's1', '--org', 'o-9-na1']);
    expect(result.status).toBe(3);
    expect(errorOf(result).message).toBe("Your login doesn't include org o-9-na1.");
  });

  it('exit 2 when FULLSTORY_API_URL points somewhere other than the login', async () => {
    fake = await startFakeFullstory();
    await fullstory(['login', '--no-browser']);
    const result = await fullstory(['sessions', 'list', '--segment', 's1'], {
      FULLSTORY_API_URL: 'https://api.example.test',
    });
    expect(result.status).toBe(2);
  });

  it('exit 3 with a damaged credentials file', async () => {
    fake = await startFakeFullstory();
    writeFileSync(join(configDir, 'credentials.json'), '{}');
    const result = await fullstory(['sessions', 'list', '--segment', 's1']);
    expect(result.status).toBe(3);
    expect(errorOf(result).message).toContain('Run login again.');
  });
});
