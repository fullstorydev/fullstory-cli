import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const bin = fileURLToPath(new URL('../bin/run.js', import.meta.url));

let configDir: string;

beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), 'fullstory-cli-'));
});

afterEach(() => {
  rmSync(configDir, { recursive: true, force: true });
});

// Keep the caller's FULLSTORY_*, agent, CI and NODE_ENV settings from changing the results.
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

function fullstory(args: string[], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [bin, ...args], {
    encoding: 'utf8',
    env: { ...isolatedEnv(), NO_COLOR: '1', FULLSTORY_CONFIG_DIR: configDir, ...env },
  });
}

const withApiKey = { FULLSTORY_API_KEY: 'na1.test-key' };
const asText = { FULLSTORY_OUTPUT: 'text' };

describe('fullstory', () => {
  it('lists every plugin topic in the root help', () => {
    const result = fullstory(['--help']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('setup');
    expect(result.stdout).toContain('analytics');
    expect(result.stdout).toContain('sessions');
  });

  it.each([[['analytics', 'metrics', 'compute', 'm-123']], [['sessions', 'list']]])(
    'placeholder %j exits 1 until it is implemented',
    args => {
      const result = fullstory(args, { ...withApiKey, ...asText });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('not implemented yet');
    },
  );

  it('takes -h for help and -v for the version', () => {
    expect(fullstory(['-h']).stdout).toContain('USAGE');
    expect(fullstory(['-v']).stdout).toMatch(/^@fullstory\/cli\/\d/);
  });

  it('exits 0 when the reader closes the pipe early', async () => {
    const child = spawn(process.execPath, [bin, '--help']);
    child.stdout.destroy();
    let stderr = '';
    child.stderr.on('data', chunk => {
      stderr += chunk;
    });
    const status = await new Promise(resolve => child.on('close', resolve));
    expect(status).toBe(0);
    expect(stderr).toBe('');
  });

  it('keeps the exit code when the reader closes the pipe early', async () => {
    const { FULLSTORY_API_KEY: _apiKey, ...env } = process.env;
    const child = spawn(process.execPath, [bin, 'sessions', 'list', '--json'], {
      env: { ...env, FULLSTORY_CONFIG_DIR: configDir },
    });
    child.stdout.destroy();
    const status = await new Promise(resolve => child.on('close', resolve));
    expect(status).toBe(3);
  });

  it('refuses to run setup without a person unless --yes is passed', () => {
    const result = fullstory(['setup'], { ...withApiKey, ...asText });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Setup needs --yes when nobody is at the terminal.');
  });

  it('needs --agent to run setup without a person', () => {
    const result = fullstory(['setup', '--yes'], { ...withApiKey, ...asText });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('--agent');
  });

  it('exits 3 from setup without a login when nobody can log in', () => {
    const result = fullstory(['setup', '--yes', '--agent', 'manual'], asText);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain('Not logged in.');
  });

  it('rejects a missing metric ID as a usage error', () => {
    const result = fullstory(['analytics', 'metrics', 'compute'], withApiKey);
    expect(result.status).toBe(2);
  });
});

describe('org-scoped commands', () => {
  it('exit 3 without a login or an API key', () => {
    const result = fullstory(['sessions', 'list'], asText);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain('Not logged in.');
    expect(result.stderr).toContain('Run fullstory login, or set FULLSTORY_API_KEY.');
  });

  it('accept --api-key in place of FULLSTORY_API_KEY', () => {
    const result = fullstory(['sessions', 'list', '--api-key', 'na1.flag-key']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('not implemented yet');
  });

  it('ignore config.json when an API key is used', () => {
    writeFileSync(join(configDir, 'config.json'), 'not json');
    const result = fullstory(['sessions', 'list'], withApiKey);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('not implemented yet');
  });

  it.each([
    [['--org', ''], 'The org is empty.'],
    [['--api-key', ''], 'The API key is empty.'],
  ])('exit 2 for an empty value: %s', (flags, message) => {
    const result = fullstory(['sessions', 'list', ...flags], withApiKey);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(message);
  });

  it.each([
    [['--org'], 'Flag --org expects a value'],
    [['--org', 'o-1', '--org', 'o-2'], '--org'],
  ])('exit 2 for a flag parse error: %s', (flags, message) => {
    const result = fullstory(['sessions', 'list', ...flags, '--json'], withApiKey);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr).error).toMatchObject({ code: 'usage' });
    expect(result.stderr).toContain(message);
  });

  it('does not echo the value of a mistyped flag', () => {
    const result = fullstory(['sessions', 'list', '--apikey=na1.secret-value'], withApiKey);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('--apikey');
    expect(result.stderr).not.toContain('secret-value');
  });

  it.each([
    [['version', '--api-key=na1.secret-value']],
    [['version', '--api-key=na1.secret-value', '--json']],
    [['--api-key=na1.secret-value', 'sessions', 'list']],
    [['sessions', 'list', '-kna1.AAA-BBB_CCC,DDD']],
    [['-kna1.AAA-BBB_CCC,DDD', 'sessions', 'list']],
    [['sessions', 'list', '--api.key=na1.AAA-BBB_CCC,DDD']],
    [['sessions', 'list', '--api-key na1.AAA-BBB_CCC,DDD']],
    [['sessions', 'list', '--json', '-k na1.AAA-BBB_CCC DDD']],
    [['--api-key=na1.AAA-BBB_CCC,DDD\r', 'sessions', 'list']],
    [['sessions', 'list', ' --api-key na1.AAA-BBB_CCC,DDD']],
    [['sessions', 'list', ' --api-key na1.AAA-BBB_CCC,DDD', '--help']],
    [['help', ' --api-key=na1.AAA-BBB_CCC,DDD']],
    [['help', '-n --api-key na1.AAA-BBB_CCC,DDD']],
    [['help', '-n_na1.AAA-BBB_CCC,DDD']],
  ])('does not echo a flag value in errors from any command: %s', args => {
    const result = fullstory(args);
    expect(result.status).not.toBe(0);
    for (const part of ['secret', 'AAA', 'BBB', 'CCC', 'DDD']) {
      expect(result.stdout + result.stderr).not.toContain(part);
    }
  });

  it('lists several unknown short flags as typed', () => {
    const result = fullstory(['sessions', 'list', '-x', '-y'], withApiKey);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('-x, -y');
  });

  it('exit 2 for a built-in command parse error', () => {
    const result = fullstory(['autocomplete', 'bogus'], { FULLSTORY_CACHE_DIR: configDir });
    expect(result.status).toBe(2);
  });

  it('gives built-in commands the same --json error shape', () => {
    const result = fullstory(['version', '--bogus', '--json']);
    expect(result.status).toBe(2);
    expect(JSON.parse(result.stdout)).toEqual({
      error: { code: 'usage', message: expect.stringContaining('--bogus') },
    });
  });

  it('exit 2 for a help parse error, without a second failure', () => {
    const result = fullstory(['help', 'bogus', '--json']);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Nonexistent flag: --json');
    expect(result.stderr).not.toContain('not found');
  });

  it('trims whitespace around the org and the API key', () => {
    const result = fullstory(['sessions', 'list'], {
      FULLSTORY_API_KEY: 'eu1.test-key\n',
      FULLSTORY_ORG: 'o-1-eu1\n',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('not implemented yet');
  });

  it('exit 2 when the API key and the org are in different regions', () => {
    const result = fullstory(['sessions', 'list', '--org', 'o-1-eu1'], withApiKey);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('The API key is for na1, but org o-1-eu1 is in eu1.');
  });

  it('exit 2 when FULLSTORY_API_URL would send the key over plain HTTP', () => {
    const result = fullstory(['sessions', 'list'], {
      ...withApiKey,
      FULLSTORY_API_URL: 'http://api.example.test',
    });
    expect(result.status).toBe(2);
    expect(JSON.parse(result.stderr).error.message).toBe('FULLSTORY_API_URL must be an https URL.');
  });
});

describe('JSON output', () => {
  it('prints errors as { error: { code, message, hint } } on stderr with --json', () => {
    const result = fullstory(['sessions', 'list', '--json'], asText);
    expect(result.status).toBe(3);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr)).toEqual({
      error: {
        code: 'auth',
        message: 'Not logged in.',
        hint: 'Run fullstory login, or set FULLSTORY_API_KEY.',
      },
    });
  });

  it('is the default when stdout is piped', () => {
    const result = fullstory(['sessions', 'list']);
    expect(result.status).toBe(3);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr).error.code).toBe('auth');
  });

  it('leaves out hint when the error has none', () => {
    const result = fullstory(['sessions', 'list'], withApiKey);
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stderr)).toEqual({
      error: { code: 'unexpected', message: '"sessions list" is not implemented yet.' },
    });
  });

  it('reports usage errors with the usage code', () => {
    const result = fullstory(['analytics', 'metrics', 'compute'], withApiKey);
    expect(result.status).toBe(2);
    expect(JSON.parse(result.stderr).error.code).toBe('usage');
  });

  it('reports an unknown command as a usage error', () => {
    const result = fullstory(['nope', '--json'], asText);
    expect(result.status).toBe(2);
    expect(JSON.parse(result.stderr)).toEqual({
      error: {
        code: 'usage',
        message: '"nope" is not a fullstory command.',
        hint: 'Run fullstory --help to see the commands.',
      },
    });
  });

  it('gives way to FULLSTORY_OUTPUT=text', () => {
    const result = fullstory(['sessions', 'list'], asText);
    expect(() => JSON.parse(result.stderr)).toThrow();
  });
});
