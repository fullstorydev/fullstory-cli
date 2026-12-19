import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Config } from '@oclif/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { browserLogin } from '../src/auth/login.ts';
import { saveLogin } from '../src/auth/login-store.ts';
import { defineCapability } from '../src/backend/capability.ts';
import { ExitCode } from '../src/exit-codes.ts';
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

/** A command that builds request headers, then builds them again after a new login is saved. */
class LoginChangesMidway extends OrgCommand {
  newLogin: () => Promise<void> = async () => {};
  async run() {
    const { flags } = await this.parse(LoginChangesMidway);
    const context = await this.resolveOrgContext(flags);
    const first = await context.requestHeaders();
    await this.newLogin();
    return { first, second: await context.requestHeaders() };
  }
}

// Long enough that a wrapped report would span several lines.
const longValue = 'v'.repeat(150);

const echo = defineCapability<Record<string, never>, unknown>({
  id: 'test.echo',
  serves: 'mcp',
  readOnly: true,
  mcp: async (_input, mcp) => (await mcp.callTool('echo', {})).structured,
  rest: (_input, rest) => rest.request('GET', '/v3beta/echo'),
});

/** Runs one capability through `backendsFor`, with debug lines kept in `logs`. */
class BackendsProbe extends OrgCommand {
  readonly logs: string[] = [];
  async run() {
    const { flags } = await this.parse(BackendsProbe);
    this.debug = (message: unknown) => void this.logs.push(String(message));
    return this.backendsFor(await this.resolveOrgContext(flags)).run(echo, {});
  }
}

const readerIsAgent = defineCapability<Record<string, never>, unknown>({
  id: 'test.reader',
  serves: 'mcp',
  readOnly: true,
  mcp: async (_input, mcp) => mcp.keepDataMarks,
});

/** Whether the MCP transport keeps data marks. */
class MarksProbe extends OrgCommand {
  async run() {
    const { flags } = await this.parse(MarksProbe);
    return this.backendsFor(await this.resolveOrgContext(flags)).run(readerIsAgent, {});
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

  it('stops when a login for another API is saved while the command runs', async () => {
    const other = await startFakeFullstory({ orgs: ['o-a-na1'] });
    try {
      const logIn = (apiUrl: string) =>
        browserLogin({
          apiUrl,
          region: 'na1',
          fetch: globalThis.fetch,
          openBrowser: undefined,
          onAuthorizeUrl: url => void fetch(url, { redirect: 'follow' }),
        });
      const login = await logIn(fake.url);
      await saveLogin(configDir, login);
      vi.stubEnv('FULLSTORY_API_URL', fake.url);
      const config = await Config.load(import.meta.url);
      Object.assign(config, { configDir });
      const command = new LoginChangesMidway(['--org', 'o-a-na1'], config);
      command.newLogin = async () => saveLogin(configDir, await logIn(other.url));

      await expect(command.run()).rejects.toMatchObject({
        message: 'Your login changed while this command ran.',
        exitCode: ExitCode.Auth,
      });
    } finally {
      await other.close();
    }
  });

  it('stops when a login for another region is saved while the command runs', async () => {
    // With FULLSTORY_API_URL set, logins for both regions use the same API URL.
    const logIn = (region: 'na1' | 'eu1') =>
      browserLogin({
        apiUrl: fake.url,
        region,
        fetch: globalThis.fetch,
        openBrowser: undefined,
        onAuthorizeUrl: url => void fetch(url, { redirect: 'follow' }),
      });
    await saveLogin(configDir, await logIn('na1'));
    vi.stubEnv('FULLSTORY_API_URL', fake.url);
    const config = await Config.load(import.meta.url);
    Object.assign(config, { configDir });
    const command = new LoginChangesMidway(['--org', 'o-a-na1'], config);
    command.newLogin = async () => saveLogin(configDir, await logIn('eu1'));

    await expect(command.run()).rejects.toMatchObject({
      message: 'Your login changed while this command ran.',
      exitCode: ExitCode.Auth,
    });
  });

  it('uses a new login for the same API that is saved while the command runs', async () => {
    const logIn = () =>
      browserLogin({
        apiUrl: fake.url,
        region: 'na1',
        fetch: globalThis.fetch,
        openBrowser: undefined,
        onAuthorizeUrl: url => void fetch(url, { redirect: 'follow' }),
      });
    await saveLogin(configDir, await logIn());
    const config = await Config.load(import.meta.url);
    Object.assign(config, { configDir });
    const command = new LoginChangesMidway(['--org', 'o-a-na1'], config);
    let newToken = '';
    command.newLogin = async () => {
      const login = await logIn();
      newToken = login.accessToken;
      await saveLogin(configDir, login);
    };

    const { first, second } = await command.run();
    expect(second.Authorization).toBe(`Bearer ${newToken}`);
    expect(second.Authorization).not.toBe(first.Authorization);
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

describe('OrgCommand.backendsFor', () => {
  it('keeps MCP data marks only when an agent reads the output', async () => {
    const config = await Config.load(import.meta.url);
    Object.assign(config, { configDir });
    vi.stubEnv('FULLSTORY_AGENT', '0');
    expect(await new MarksProbe(['--api-key', 'na1.key'], config).run()).toBe(false);
    vi.stubEnv('FULLSTORY_AGENT', '1');
    expect(await new MarksProbe(['--api-key', 'na1.key'], config).run()).toBe(true);
  });

  it('wires both transports, debug lines and a one-line compare report on stderr', async () => {
    const clientVersions: unknown[] = [];
    await fake.close();
    fake = await startFakeFullstory({
      mcp: request => {
        if (request.method === 'initialize') {
          clientVersions.push(
            (request.params as { clientInfo?: { version?: unknown } }).clientInfo?.version,
          );
          return { protocolVersion: '2025-06-18', capabilities: {} };
        }
        return { structuredContent: { value: `mcp-${longValue}` } };
      },
      route: request =>
        request.method === 'GET' && request.path === '/v3beta/echo'
          ? { status: 200, body: { value: `rest-${longValue}` } }
          : undefined,
    });
    vi.stubEnv('FULLSTORY_API_URL', fake.url);
    vi.stubEnv('FULLSTORY_BACKEND_COMPARE', '1');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    // oclif writes warnings with console.error, which vitest captures on its own.
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const config = await Config.load(import.meta.url);
    Object.assign(config, { configDir, version: '9.8.7' });

    const command = new BackendsProbe(['--api-key', 'na1.key'], config);
    const output = await command.run();
    const written = [
      ...stderr.mock.calls.map(([chunk]) => String(chunk)),
      ...consoleError.mock.calls.map(args => `${args.join(' ')}\n`),
    ].join('');
    vi.restoreAllMocks();

    expect(output).toEqual({ value: `mcp-${longValue}` });
    expect(written.split('\n').filter(line => line)).toEqual([
      `compare test.echo: mcp and rest differ at $.value (mcp: "mcp-${longValue}", rest: "rest-${longValue}").`,
    ]);
    expect(command.logs).toEqual(['test.echo: running on mcp.', 'test.echo: running on rest.']);
    expect(clientVersions).toEqual(['9.8.7']);
    const urls = fetchSpy.mock.calls.map(([url]) => String(url));
    expect(urls).toContain(`${fake.url}/mcp/fullstory`);
    expect(urls).toContain(`${fake.url}/v3beta/echo`);
  });
});
