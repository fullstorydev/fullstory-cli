import { describe, expect, it } from 'vitest';
import { LoginStoreError, type SavedLogin } from '../src/auth/login-store.ts';
import { ConfigError } from '../src/config.ts';
import { ExitCode } from '../src/exit-codes.ts';
import { resolveTarget, type TargetInputs, targetEnvInputs } from '../src/target.ts';

const api = 'https://api.fullstory.com';

function saved(orgs: [string, ...string[]], overrides: Partial<SavedLogin> = {}): SavedLogin {
  return {
    version: 1,
    apiUrl: api,
    region: 'na1',
    authServer: 'https://auth.example.test',
    clientId: 'client',
    accessToken: 'token',
    accessTokenExpiresAt: 0,
    refreshToken: 'refresh',
    email: undefined,
    orgs,
    signedInAt: 0,
    ...overrides,
  };
}

const two = saved(['o-a-na1', 'o-b-na1']);
const base: TargetInputs = {
  apiKey: undefined,
  org: undefined,
  apiUrlOverride: undefined,
  login: two,
  config: {},
  bin: 'fullstory',
};

describe('resolveTarget', () => {
  // Precedence: --org or FULLSTORY_ORG, then the saved default, then the only org commands offer.
  it.each<[string, Partial<TargetInputs>, string | undefined]>([
    [
      '--org over the saved default',
      { org: ' o-b-na1 ', config: { defaultOrg: 'o-a-na1' } },
      'o-b-na1',
    ],
    ['the saved default', { config: { defaultOrg: 'o-a-na1' } }, 'o-a-na1'],
    ['the only org', { login: saved(['o-a-na1']) }, 'o-a-na1'],
    ['the only org in the region', { login: saved(['o-a-na1', 'o-b-eu1']) }, 'o-a-na1'],
    ["an API key's own org", { apiKey: 'na1.key', config: { defaultOrg: 'o-a-na1' } }, undefined],
    ['--org with an API key', { apiKey: ' na1.key\n', org: 'o-c-na1' }, 'o-c-na1'],
  ])('picks %s', (_name, inputs, org) => {
    const result = resolveTarget({ ...base, ...inputs });
    expect(result).toMatchObject({ ok: true, org });
  });

  it('gives a login its own region and API URL, and an API key the region it names', () => {
    expect(resolveTarget({ ...base, org: 'o-a-na1' })).toEqual({
      ok: true,
      credential: { kind: 'login', orgs: two.orgs, region: 'na1', apiUrl: api, email: undefined },
      org: 'o-a-na1',
      region: 'na1',
      apiUrl: api,
    });
    expect(resolveTarget({ ...base, apiKey: 'eu1.key' })).toEqual({
      ok: true,
      credential: { kind: 'apiKey', apiKey: 'eu1.key' },
      org: undefined,
      region: 'eu1',
      apiUrl: 'https://api.eu1.fullstory.com',
    });
    const local = 'http://127.0.0.1:9/';
    expect(resolveTarget({ ...base, apiKey: 'key', apiUrlOverride: local })).toMatchObject({
      ok: true,
      apiUrl: 'http://127.0.0.1:9',
    });
    const loggedInLocally = saved(['o-a-na1'], { apiUrl: 'http://127.0.0.1:9' });
    expect(resolveTarget({ ...base, login: loggedInLocally, apiUrlOverride: local })).toMatchObject(
      { ok: true, apiUrl: 'http://127.0.0.1:9' },
    );
  });

  it.each<[string, Partial<TargetInputs>, object]>([
    [
      'blank-key',
      { apiKey: '  ' },
      {
        message: 'The API key is empty.',
        hint: 'Set a key or unset FULLSTORY_API_KEY.',
        exitCode: ExitCode.Usage,
      },
    ],
    [
      'not-logged-in',
      { login: undefined },
      {
        message: 'Not logged in.',
        hint: 'Run fullstory login, or set FULLSTORY_API_KEY.',
        exitCode: ExitCode.Auth,
      },
    ],
    [
      'damaged-login',
      { login: new LoginStoreError('credentials.json is damaged.') },
      {
        message: 'credentials.json is damaged.',
        hint: 'Run fullstory login.',
        exitCode: ExitCode.Auth,
      },
    ],
    [
      'damaged-login',
      {
        login: new LoginStoreError('credentials.json is a folder, not a login file.', {
          fixFirst: 'Move or remove it',
        }),
      },
      {
        message: 'credentials.json is a folder, not a login file.',
        hint: 'Move or remove it, then run fullstory login.',
        exitCode: ExitCode.Auth,
      },
    ],
    [
      'blank-org',
      { org: '  ' },
      {
        message: 'The org is empty.',
        hint: 'Pass an org ID or unset FULLSTORY_ORG.',
        exitCode: ExitCode.Usage,
        reason: 'FULLSTORY_ORG is blank.',
      },
    ],
    [
      'config-unreadable',
      { config: new ConfigError('config.json is not valid JSON.') },
      { message: 'config.json is not valid JSON.', hint: undefined, exitCode: ExitCode.Usage },
    ],
    [
      'several-orgs',
      {},
      {
        message: 'Several orgs are available: o-a-na1, o-b-na1.',
        hint: 'Pass --org or set FULLSTORY_ORG to one of them.',
        exitCode: ExitCode.Usage,
        reason: 'Your login has several orgs, so commands need --org.',
      },
    ],
    [
      'org-not-in-login',
      { org: 'o-z-na1' },
      {
        message: "Your login doesn't include org o-z-na1.",
        hint: 'Use one of o-a-na1, o-b-na1, or run fullstory login and allow o-z-na1.',
        exitCode: ExitCode.Auth,
        reason: "FULLSTORY_ORG is o-z-na1, which your login doesn't include.",
      },
    ],
    [
      'org-not-in-login',
      { config: { defaultOrg: 'o-z-na1' } },
      { reason: "The saved default org o-z-na1 isn't in your login." },
    ],
    [
      'region-mismatch',
      { login: saved(['o-a-na1', 'o-b-eu1']), org: 'o-b-eu1' },
      {
        message: 'Your login is for na1, but org o-b-eu1 is in eu1.',
        hint: 'Use an org in na1, or credentials from eu1.',
        exitCode: ExitCode.Usage,
        reason: 'FULLSTORY_ORG is o-b-eu1, in eu1, but your login is for na1.',
      },
    ],
    [
      'region-mismatch',
      { login: saved(['o-a-na1', 'o-b-eu1']), config: { defaultOrg: 'o-b-eu1' } },
      { reason: 'The saved default org o-b-eu1 is in eu1, but your login is for na1.' },
    ],
    [
      'region-mismatch',
      { login: saved(['o-b-eu1']) },
      {
        reason: "Your login's only org o-b-eu1 is in eu1, but your login is for na1.",
        hint: 'Run fullstory login --region eu1.',
      },
    ],
    [
      'region-mismatch',
      { login: saved(['o-b-eu1', 'o-c-eu1']), org: 'o-b-eu1' },
      {
        hint: 'Run fullstory login --region eu1.',
        reason: 'FULLSTORY_ORG is o-b-eu1, in eu1, but your login is for na1.',
      },
    ],
    [
      'region-mismatch',
      { apiKey: 'na1.key', org: 'o-b-eu1' },
      {
        message: 'The API key is for na1, but org o-b-eu1 is in eu1.',
        reason: 'FULLSTORY_ORG is o-b-eu1, in eu1, but the API key is for na1.',
      },
    ],
    [
      'unsafe-api-url',
      { org: 'o-a-na1', apiUrlOverride: 'http://api.example.test' },
      {
        message: 'FULLSTORY_API_URL must be an https URL.',
        hint: 'Use https://, or http:// only for localhost.',
        exitCode: ExitCode.Usage,
      },
    ],
    [
      'unsafe-api-url',
      { apiKey: 'na1.key', apiUrlOverride: 'http://api.example.test' },
      { message: 'FULLSTORY_API_URL must be an https URL.' },
    ],
    [
      'api-url-mismatch',
      { org: 'o-a-na1', apiUrlOverride: 'https://api.example.test' },
      {
        message: `You logged in to ${api}, but FULLSTORY_API_URL is https://api.example.test.`,
        hint: 'Unset FULLSTORY_API_URL, or run fullstory login again.',
        exitCode: ExitCode.Usage,
      },
    ],
  ])('stops for %s', (kind, inputs, problem) => {
    const result = resolveTarget({ ...base, ...inputs });
    expect(result).toMatchObject({ ok: false, problem: { kind, ...problem } });
    if (!result.ok && !('reason' in problem))
      expect(result.problem.reason).toBe(result.problem.message);
  });

  it('passes the trimmed key and the login email on in the credential', () => {
    expect(resolveTarget({ ...base, apiKey: ' na1.key\n' })).toMatchObject({
      credential: { kind: 'apiKey', apiKey: 'na1.key' },
    });
    const withEmail = saved(['o-a-na1'], { email: 'ana@example.com' });
    expect(resolveTarget({ ...base, login: withEmail })).toMatchObject({
      credential: { kind: 'login', email: 'ana@example.com' },
    });
  });

  it('says an org is outside the login before checking its region, and offers orgs in the region', () => {
    const twoRegions = saved(['o-a-na1', 'o-b-eu1']);
    expect(resolveTarget({ ...base, login: twoRegions, org: 'o-9-eu1' })).toMatchObject({
      ok: false,
      problem: {
        kind: 'org-not-in-login',
        hint: 'Use one of o-a-na1, or run fullstory login and allow o-9-eu1.',
      },
    });
  });

  it('leaves out the credential only when the credential is the problem', () => {
    expect(resolveTarget({ ...base, apiKey: ' ' })).toMatchObject({ credential: undefined });
    expect(resolveTarget({ ...base, login: undefined })).toMatchObject({ credential: undefined });
    expect(resolveTarget(base)).toMatchObject({ credential: { kind: 'login' } });
  });

  it("ignores the saved login and config.json when there is an API key, so they can't break it", () => {
    const broken = {
      login: new LoginStoreError('damaged'),
      config: new ConfigError('not valid JSON'),
    };
    expect(resolveTarget({ ...base, ...broken, apiKey: 'na1.key' })).toMatchObject({ ok: true });
  });

  // Commands report the first problem, so the order is part of what they print.
  it.each<[string, Partial<TargetInputs>, string]>([
    ['a blank key before the login', { apiKey: ' ', login: undefined }, 'blank-key'],
    ['the login before a blank org', { login: undefined, org: ' ' }, 'not-logged-in'],
    ['a blank org before config.json', { org: ' ', config: new ConfigError('bad') }, 'blank-org'],
    ['config.json before the org choice', { config: new ConfigError('bad') }, 'config-unreadable'],
    ['the org choice before the region', { login: saved(['o-a-eu1', 'o-b-eu1']) }, 'several-orgs'],
    [
      'the region before the API URL',
      { apiKey: 'na1.key', org: 'o-b-eu1', apiUrlOverride: 'http://api.example.test' },
      'region-mismatch',
    ],
    [
      'an unsafe API URL before the login API check',
      { org: 'o-a-na1', apiUrlOverride: 'http://api.example.test' },
      'unsafe-api-url',
    ],
  ])('checks %s', (_name, inputs, kind) => {
    expect(resolveTarget({ ...base, ...inputs })).toMatchObject({ ok: false, problem: { kind } });
  });

  it('trims FULLSTORY_API_URL, as it trims the key and the org', () => {
    expect(resolveTarget({ ...base, org: 'o-a-na1', apiUrlOverride: ` ${api}/ ` })).toMatchObject({
      ok: true,
      apiUrl: api,
    });
    expect(
      resolveTarget({ ...base, org: 'o-a-na1', apiUrlOverride: 'https://api.example.test ' }),
    ).toMatchObject({
      problem: {
        message: `You logged in to ${api}, but FULLSTORY_API_URL is https://api.example.test.`,
      },
    });
    expect(resolveTarget({ ...base, org: 'o-a-na1', apiUrlOverride: '  ' })).toMatchObject({
      ok: true,
      apiUrl: api,
    });
  });

  it('trims the saved default org, and treats a blank one as none', () => {
    expect(
      resolveTarget({ ...base, login: two, config: { defaultOrg: ' o-b-na1 ' } }),
    ).toMatchObject({
      ok: true,
      org: 'o-b-na1',
    });
    expect(resolveTarget({ ...base, login: two, config: { defaultOrg: '  ' } })).toMatchObject({
      problem: { kind: 'several-orgs' },
    });
  });

  it('treats an empty FULLSTORY_API_URL as unset', () => {
    expect(resolveTarget({ ...base, org: 'o-a-na1', apiUrlOverride: '' })).toMatchObject({
      ok: true,
      apiUrl: api,
    });
  });
});

describe('targetEnvInputs', () => {
  it('reads the env vars commands read, and treats an empty one as unset, as oclif does', () => {
    expect(
      targetEnvInputs({ FULLSTORY_API_KEY: '', FULLSTORY_ORG: '', FULLSTORY_API_URL: '' }),
    ).toEqual({ apiKey: undefined, org: undefined, apiUrlOverride: undefined });
    expect(
      targetEnvInputs({
        FULLSTORY_API_KEY: ' k ',
        FULLSTORY_ORG: ' ',
        FULLSTORY_API_URL: 'https://api.example.test',
      }),
    ).toEqual({ apiKey: ' k ', org: ' ', apiUrlOverride: 'https://api.example.test' });
  });
});
