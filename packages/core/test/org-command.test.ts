import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Config } from '@oclif/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { browserLogin } from '../src/auth/login.ts';
import { saveLogin } from '../src/auth/login-store.ts';
import { OrgCommand, orgHeader } from '../src/org-command.ts';
import { type FakeFullstory, startFakeFullstory } from './support/fake-fullstory.ts';

class Probe extends OrgCommand {
  async run() {
    const { flags } = await this.parse(Probe);
    const context = await this.resolveOrgContext(flags);
    return {
      first: await context.requestHeaders(),
      refreshed: await context.requestHeaders({ refresh: true }),
    };
  }
}

/** Two commands that sent the same token, both told to refresh it. */
class TwoCommands extends OrgCommand {
  async run() {
    const { flags } = await this.parse(TwoCommands);
    const one = await this.resolveOrgContext(flags);
    const two = await this.resolveOrgContext(flags);
    await one.requestHeaders();
    await two.requestHeaders();
    return {
      one: await one.requestHeaders({ refresh: true }),
      two: await two.requestHeaders({ refresh: true }),
    };
  }
}

/** One command that sent the same token twice, both requests refused. */
class TwoRequests extends OrgCommand {
  async run() {
    const { flags } = await this.parse(TwoRequests);
    const context = await this.resolveOrgContext(flags);
    const sentOne = await context.requestHeaders();
    const sentTwo = await context.requestHeaders();
    return {
      one: await context.requestHeaders({ refresh: true, refused: sentOne }),
      // Headers that went through a Headers object come back with lowercase names.
      two: await context.requestHeaders({
        refresh: true,
        refused: Object.fromEntries(new Headers(sentTwo)),
      }),
    };
  }
}

let configDir: string;
let fake: FakeFullstory;

beforeEach(async () => {
  configDir = mkdtempSync(join(tmpdir(), 'fullstory-org-command-'));
  fake = await startFakeFullstory({ orgs: ['o-a-na1', 'o-b-na1'] });
  for (const name of ['FULLSTORY_API_KEY', 'FULLSTORY_ORG', 'FULLSTORY_API_URL']) {
    vi.stubEnv(name, '');
  }
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fake.close();
  rmSync(configDir, { recursive: true, force: true });
});

async function probe(argv: string[]) {
  const config = await Config.load(import.meta.url);
  Object.assign(config, { configDir });
  return new Probe(argv, config).run();
}

describe('OrgContext.requestHeaders', () => {
  it('sends the login token and org, and gets a new token when asked to refresh', async () => {
    const login = await browserLogin({
      apiUrl: fake.url,
      region: 'na1',
      fetch: globalThis.fetch,
      openBrowser: undefined,
      onAuthorizeUrl: url => void fetch(url, { redirect: 'follow' }),
    });
    await saveLogin(configDir, login);

    const { first, refreshed } = await probe(['--org', 'o-b-na1']);
    expect(first).toEqual({
      'User-Agent': expect.stringContaining('fullstory'),
      Authorization: `Bearer ${login.accessToken}`,
      [orgHeader]: 'o-b-na1',
    });
    expect(refreshed.Authorization).not.toBe(first.Authorization);
    expect(refreshed[orgHeader]).toBe('o-b-na1');
    expect(fake.tokenRequests.refresh_token).toBe(1);
    // The refresh is the last token request; the login above came from the test, not the CLI.
    expect(fake.userAgents['/oauth/token']?.at(-1)).toMatch(/^fullstory-cli\//);
  });

  it('refreshes once when two commands were refused the same token', async () => {
    const login = await browserLogin({
      apiUrl: fake.url,
      region: 'na1',
      fetch: globalThis.fetch,
      openBrowser: undefined,
      onAuthorizeUrl: url => void fetch(url, { redirect: 'follow' }),
    });
    await saveLogin(configDir, login);
    const config = await Config.load(import.meta.url);
    Object.assign(config, { configDir });

    const { one, two } = await new TwoCommands(['--org', 'o-a-na1'], config).run();
    expect(fake.tokenRequests.refresh_token).toBe(1);
    expect(two.Authorization).toBe(one.Authorization);
    expect(one.Authorization).not.toBe(`Bearer ${login.accessToken}`);
  });

  it('refreshes once when one command was refused the same token twice', async () => {
    const login = await browserLogin({
      apiUrl: fake.url,
      region: 'na1',
      fetch: globalThis.fetch,
      openBrowser: undefined,
      onAuthorizeUrl: url => void fetch(url, { redirect: 'follow' }),
    });
    await saveLogin(configDir, login);
    const config = await Config.load(import.meta.url);
    Object.assign(config, { configDir });

    const { one, two } = await new TwoRequests(['--org', 'o-a-na1'], config).run();
    expect(fake.tokenRequests.refresh_token).toBe(1);
    expect(two.Authorization).toBe(one.Authorization);
    expect(one.Authorization).not.toBe(`Bearer ${login.accessToken}`);
  });

  it('sends an API key as is, with no org header and no refresh', async () => {
    const { first, refreshed } = await probe(['--api-key', 'na1.key']);
    expect(first).toEqual({
      'User-Agent': expect.stringContaining('fullstory'),
      Authorization: 'Bearer na1.key',
    });
    expect(refreshed).toEqual(first);
    expect(fake.tokenRequests.refresh_token).toBeUndefined();
  });
});
