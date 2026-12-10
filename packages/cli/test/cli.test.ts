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

  it.each([[['setup']], [['analytics', 'metrics', 'compute', 'm-123']], [['sessions', 'list']]])(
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
    [['--org', ''], 'The org is empty.', 'Pass an org ID or unset FULLSTORY_ORG.'],
    [['--api-key', ''], 'The API key is empty.', 'Pass a key or unset FULLSTORY_API_KEY.'],
  ])('exit 2 for an empty value: %s', (flags, message, hint) => {
    const result = fullstory(['sessions', 'list', ...flags], withApiKey);
    expect(result.status).toBe(2);
    expect(JSON.parse(result.stderr).error).toEqual({ code: 'usage', message, hint });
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
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr)).toEqual({
      error: { code: 'usage', message: expect.stringContaining('--bogus') },
    });
  });

  it.each([
    [['help', 'bogus'], '"bogus" is not a fullstory command.'],
    [['help', 'sessions', 'bogus'], '"sessions bogus" is not a fullstory command.'],
  ])('exit 2 for help on an unknown command: %s', (args, message) => {
    const result = fullstory(args, asText);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(message);
    expect(result.stderr).toContain('Run fullstory --help to see the commands.');
  });

  it.each([
    [['sessions', '--json', 'list'], 'fullstory sessions --help'],
    [['analytics', 'metrics', '--json', 'compute', 'm1'], 'fullstory analytics metrics --help'],
    [['sessions', '--org', 'o-1'], 'fullstory sessions --help'],
    [['--json', 'sessions', 'list'], 'fullstory --help'],
    [['--api-key=na1.secret-value', 'bogus'], 'fullstory --help'],
  ])('exit 2 for flags before the command name: %s', (args, hint) => {
    const result = fullstory(args, asText);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Flags go after the command name.');
    expect(result.stderr).toContain(hint);
    expect(result.stderr).not.toContain('secret');
  });

  it.each([[['sessions']], [['sessions', '--help']], [['sessions', '--json']]])(
    'shows topic help for %s',
    args => {
      const result = fullstory(args);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('sessions list');
    },
  );

  it.each([
    [['help', 'bogus'], '"bogus" is not a fullstory command.'],
    [['autocomplete', 'bogus'], 'Expected bogus to be one of'],
  ])('gives errors outside Fullstory commands as JSON to agents: %s', (args, message) => {
    const result = fullstory(args, { CLAUDECODE: '1', FULLSTORY_CACHE_DIR: configDir });
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr).error).toMatchObject({
      code: 'usage',
      message: expect.stringContaining(message),
    });
  });

  it('gives built-in version output as JSON when piped', () => {
    const result = fullstory(['version']);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toHaveProperty('cliVersion');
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
    expect(JSON.parse(result.stderr).error).toEqual({
      code: 'usage',
      message: 'The API key is for na1, but org o-1-eu1 is in eu1.',
      hint: 'Use an org in na1, or credentials from eu1.',
    });
  });

  it('exit 2 when FULLSTORY_API_URL would send the key over plain HTTP', () => {
    const result = fullstory(['sessions', 'list'], {
      ...withApiKey,
      FULLSTORY_API_URL: 'http://api.example.test',
    });
    expect(result.status).toBe(2);
    expect(JSON.parse(result.stderr).error).toEqual({
      code: 'usage',
      message: 'FULLSTORY_API_URL must be an https URL.',
      hint: 'Use https://, or http:// only for localhost.',
    });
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

  it('says the command name is empty for fullstory ""', () => {
    const result = fullstory([''], asText);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('The command name is empty.');
  });

  it.each([
    [
      { FULLSTORY_OUTPUT: 'json' },
      '{"error":{"code":"interrupted","message":"Stopped with Ctrl-C."}}\n',
    ],
    [
      { FULLSTORY_OUTPUT: 'json', STDERR_TTY: '1' },
      '\n{"error":{"code":"interrupted","message":"Stopped with Ctrl-C."}}\n',
    ],
    [{ FULLSTORY_OUTPUT: 'text' }, '\n'],
  ])('exits 130 on Ctrl-C with %j', (env, stderr) => {
    const preload = fileURLToPath(new URL('./fixtures/sigint.mjs', import.meta.url));
    const result = spawnSync(process.execPath, ['--import', preload, bin, 'help'], {
      encoding: 'utf8',
      env: { ...isolatedEnv(), FULLSTORY_CONFIG_DIR: configDir, ...env },
    });
    expect(result.status).toBe(130);
    expect(result.stderr).toBe(stderr);
  });

  it('exits 130 on Ctrl-C after a command removed its own listener', () => {
    const preload = fileURLToPath(
      new URL('./fixtures/sigint-after-own-listener.mjs', import.meta.url),
    );
    const result = spawnSync(process.execPath, ['--import', preload, bin, 'help'], {
      encoding: 'utf8',
      env: { ...isolatedEnv(), FULLSTORY_CONFIG_DIR: configDir, FULLSTORY_OUTPUT: 'json' },
    });
    expect(result.status).toBe(130);
    expect(JSON.parse(result.stderr).error.code).toBe('interrupted');
  });

  it('lets a slow reader take all of stdout before a crash exits', async () => {
    const preload = fileURLToPath(new URL('./fixtures/big-output-then-crash.mjs', import.meta.url));
    const child = spawn(process.execPath, ['--import', preload, bin, 'help'], {
      env: { ...isolatedEnv(), FULLSTORY_CONFIG_DIR: configDir, FULLSTORY_OUTPUT: 'json' },
    });
    // Start reading late, so most of the output is still queued when the crash happens.
    child.stdout.pause();
    await new Promise(resolve => setTimeout(resolve, 500));
    let bytes = 0;
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
    });
    child.stdout.resume();
    const status = await new Promise(resolve => child.on('close', resolve));
    expect(status).toBe(1);
    expect(bytes).toBeGreaterThanOrEqual(1_000_000);
  });

  it('reports only the first of two crashes', () => {
    const preload = fileURLToPath(new URL('./fixtures/two-stray-rejections.mjs', import.meta.url));
    const result = spawnSync(process.execPath, ['--import', preload, bin, 'help'], {
      encoding: 'utf8',
      env: { ...isolatedEnv(), FULLSTORY_CONFIG_DIR: configDir, FULLSTORY_OUTPUT: 'json' },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toBe('{"error":{"code":"unexpected","message":"first"}}\n');
  });

  it('keeps the exit code and message when the reader closed stdout', async () => {
    const child = spawn(process.execPath, [bin, 'bogus'], {
      env: { ...isolatedEnv(), FULLSTORY_CONFIG_DIR: configDir, FULLSTORY_OUTPUT: 'text' },
    });
    child.stdout.destroy();
    let stderr = '';
    child.stderr.on('data', chunk => {
      stderr += chunk;
    });
    const status = await new Promise(resolve => child.on('close', resolve));
    expect(status).toBe(2);
    expect(stderr).toContain('"bogus" is not a fullstory command.');
  });

  it('shows a command error thrown from a callback the oclif way in text mode', () => {
    const preload = fileURLToPath(new URL('./fixtures/callback-error.mjs', import.meta.url));
    const result = spawnSync(process.execPath, ['--import', preload, bin, 'help'], {
      encoding: 'utf8',
      env: { ...isolatedEnv(), FULLSTORY_CONFIG_DIR: configDir, FULLSTORY_OUTPUT: 'text' },
    });
    expect(result.status).toBe(5);
    expect(result.stderr).toContain('Error: Callback failed.');
    expect(result.stderr).toContain('Retry later.');
  });

  it('exits at once after a JSON error, even with something still pending', () => {
    const preload = fileURLToPath(new URL('./fixtures/open-handle.mjs', import.meta.url));
    const started = Date.now();
    const result = spawnSync(process.execPath, ['--import', preload, bin, 'sessions', 'list'], {
      encoding: 'utf8',
      env: { ...isolatedEnv(), FULLSTORY_CONFIG_DIR: configDir, FULLSTORY_OUTPUT: 'json' },
    });
    expect(result.status).toBe(3);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('prints only the error JSON in development mode', () => {
    const result = fullstory(['analytics', 'metrics', 'compute'], {
      FULLSTORY_OUTPUT: 'json',
      NODE_ENV: 'development',
    });
    expect(result.status).toBe(2);
    expect(result.stderr.trim().split('\n')).toHaveLength(1);
    expect(JSON.parse(result.stderr).error.code).toBe('usage');
  });

  function withPreload(fixture: string, args: string[], env: Record<string, string>) {
    const preload = fileURLToPath(new URL(`./fixtures/${fixture}`, import.meta.url));
    return spawnSync(process.execPath, ['--import', preload, bin, ...args], {
      encoding: 'utf8',
      env: { ...isolatedEnv(), FULLSTORY_CONFIG_DIR: configDir, ...env },
      timeout: 10_000,
    });
  }

  it('reports a crash with a value that cannot become a string', () => {
    const result = withPreload('null-prototype-rejection.mjs', ['help'], {
      FULLSTORY_OUTPUT: 'json',
    });
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stderr).error.code).toBe('unexpected');
  });

  it('prints nothing on stdout after a crash was reported', () => {
    const result = withPreload('output-after-crash.mjs', ['help'], { FULLSTORY_OUTPUT: 'json' });
    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain('LATE RESULT');
  });

  it('lets a slow stderr reader get the error after a large stderr write', async () => {
    const preload = fileURLToPath(new URL('./fixtures/big-stderr-then-crash.mjs', import.meta.url));
    const child = spawn(process.execPath, ['--import', preload, bin, 'help'], {
      env: { ...isolatedEnv(), FULLSTORY_CONFIG_DIR: configDir, FULLSTORY_OUTPUT: 'json' },
    });
    child.stderr.pause();
    await new Promise(resolve => setTimeout(resolve, 500));
    let stderr = '';
    child.stderr.on('data', chunk => {
      stderr += chunk;
    });
    child.stderr.resume();
    const status = await new Promise(resolve => child.on('close', resolve));
    expect(status).toBe(1);
    expect(stderr.trim().split('\n').at(-1)).toBe(
      '{"error":{"code":"unexpected","message":"stray failure"}}',
    );
  });

  it('exits 0 when a socket reader leaves during a successful command', async () => {
    const preload = fileURLToPath(new URL('./fixtures/big-output.mjs', import.meta.url));
    for (let attempt = 0; attempt < 15; attempt++) {
      // spawn gives the child a socket for stdout; closing it early can reset instead of EPIPE.
      const child = spawn(process.execPath, ['--import', preload, bin, 'version'], {
        env: { ...isolatedEnv(), FULLSTORY_CONFIG_DIR: configDir, FULLSTORY_OUTPUT: 'json' },
      });
      let received = 0;
      child.stdout.on('data', chunk => {
        received += chunk.length;
        if (received > 200_000) child.stdout.destroy();
      });
      let stderr = '';
      child.stderr.on('data', chunk => {
        stderr += chunk;
      });
      const status = await new Promise(resolve => child.on('close', resolve));
      expect({ status, stderr }).toEqual({ status: 0, stderr: '' });
    }
  });

  it('exits 0 when the stderr reader left during a successful command', async () => {
    const child = spawn(process.execPath, [bin, 'version'], {
      env: { ...isolatedEnv(), FULLSTORY_CONFIG_DIR: configDir, FULLSTORY_OUTPUT: 'json' },
    });
    child.stderr.destroy();
    child.stdout.resume();
    const status = await new Promise(resolve => child.on('close', resolve));
    expect(status).toBe(0);
  });

  it('exits 0 for `2>&1 | head` when head stops reading', () => {
    const command = `set -o pipefail; "${process.execPath}" "${bin}" --help 2>&1 | head -c 1 >/dev/null`;
    const result = spawnSync('bash', ['-c', command], {
      env: { ...isolatedEnv(), FULLSTORY_CONFIG_DIR: configDir },
    });
    expect(result.status).toBe(0);
  });

  it('turns a callback error with exit 256 into exit 1 in text mode', () => {
    const result = withPreload('callback-error-256.mjs', ['help'], { FULLSTORY_OUTPUT: 'text' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Callback failed.');
  });

  it('lets a slow stderr reader get all of a long text error', async () => {
    const preload = fileURLToPath(new URL('./fixtures/big-callback-error.mjs', import.meta.url));
    const child = spawn(process.execPath, ['--import', preload, bin, 'help'], {
      env: { ...isolatedEnv(), FULLSTORY_CONFIG_DIR: configDir, FULLSTORY_OUTPUT: 'text' },
    });
    child.stderr.pause();
    await new Promise(resolve => setTimeout(resolve, 500));
    let stderr = '';
    child.stderr.on('data', chunk => {
      stderr += chunk;
    });
    child.stderr.resume();
    const status = await new Promise(resolve => child.on('close', resolve));
    expect(status).toBe(5);
    expect(stderr).toContain('END_OF_MESSAGE');
  });

  it.each(['256', '0', '-1', '1.5'])(
    'turns an exit code of %s outside a command into exit 1 in text mode',
    exitCode => {
      const result = withPreload('init-error.mjs', ['version'], {
        FULLSTORY_OUTPUT: 'text',
        INIT_EXIT: exitCode,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Init failed.');
    },
  );

  it('fails when stdout cannot be written, like a full disk', () => {
    const out = join(configDir, 'out.txt');
    const command = `ulimit -f 0; "${process.execPath}" "${bin}" version > "${out}"`;
    const result = spawnSync('bash', ['-c', command], {
      encoding: 'utf8',
      env: { ...isolatedEnv(), FULLSTORY_CONFIG_DIR: configDir, FULLSTORY_OUTPUT: 'json' },
    });
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stderr).error.code).toBe('unexpected');
  });

  async function runWithLateReader(fixture: string, args: string[], env: Record<string, string>) {
    const preload = fileURLToPath(new URL(`./fixtures/${fixture}`, import.meta.url));
    const child = spawn(process.execPath, ['--import', preload, bin, ...args], {
      env: { ...isolatedEnv(), FULLSTORY_CONFIG_DIR: configDir, ...env },
    });
    let stderr = '';
    child.stderr.on('data', chunk => {
      stderr += chunk;
    });
    // Listen first: the child may exit before reading starts.
    const closed = new Promise(resolve => child.on('close', resolve));
    // Start reading late, so the exit is still waiting for output when the crash happens.
    child.stdout.pause();
    await new Promise(resolve => setTimeout(resolve, 500));
    child.stdout.resume();
    const status = await closed;
    return { status, stderr };
  }

  it.each(['json', 'text'])('reports a crash after this.exit(0) in %s mode', async format => {
    const result = await runWithLateReader('crash-after-exit-zero.mjs', ['version'], {
      FULLSTORY_OUTPUT: format,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('late failure');
  });

  it.each(['json', 'text'])(
    'keeps the code of a callback error after this.exit(0) in %s mode',
    async format => {
      const result = await runWithLateReader('callback-error-after-exit-zero.mjs', ['version'], {
        FULLSTORY_OUTPUT: format,
      });
      expect(result.status).toBe(3);
      expect(result.stderr).toContain('late callback error');
    },
  );

  it.each([
    ['json', '0'],
    ['json', '6'],
    ['text', '0'],
    ['text', '6'],
  ])(
    'keeps a failed command code when a callback calls this.exit later (%s, exit %s)',
    async (format, lateExit) => {
      const result = await runWithLateReader('error-then-callback-exit.mjs', ['version'], {
        FULLSTORY_OUTPUT: format,
        LATE_EXIT: lateExit,
      });
      expect(result.status).toBe(5);
      expect(result.stderr).toContain('the message');
    },
  );

  it('writes one error line, matching the exit code, when a crash lands before the command fails', async () => {
    const result = await runWithLateReader('crash-then-error.mjs', ['version'], {
      FULLSTORY_OUTPUT: 'json',
    });
    const lines = result.stderr.trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toEqual({
      error: { code: 'unexpected', message: 'late reject' },
    });
    expect(result.status).toBe(1);
  });

  it('keeps the error line and its code when Ctrl-C arrives while it drains', async () => {
    const result = await runWithLateReader('error-then-sigint.mjs', ['version'], {
      FULLSTORY_OUTPUT: 'json',
    });
    const lines = result.stderr.trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toEqual({
      error: { code: 'retryable', message: 'main failed' },
    });
    expect(result.status).toBe(5);
  });

  it.each([['bogus'], ['--json', 'sessions', 'list'], ['help', 'bogus']])(
    'writes only the crash line when a crash lands before %s fails',
    async (...args) => {
      const result = await runWithLateReader('crash-before-command.mjs', args, {
        FULLSTORY_OUTPUT: 'json',
      });
      const lines = result.stderr.trim().split('\n');
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0] ?? '')).toEqual({
        error: { code: 'unexpected', message: 'early failure' },
      });
      expect(result.status).toBe(1);
    },
  );

  it('ends the terminal line when Ctrl-C arrives while an error line drains', async () => {
    const result = await runWithLateReader('error-then-sigint.mjs', ['version'], {
      FULLSTORY_OUTPUT: 'json',
      STDERR_TTY: '1',
    });
    expect(result.stderr).toBe('{"error":{"code":"retryable","message":"main failed"}}\n\n');
    expect(result.status).toBe(5);
  });

  it('keeps the usage error line and exit 2 when Ctrl-C arrives while it drains', async () => {
    const result = await runWithLateReader('sigint-after-usage-error.mjs', ['bogus'], {
      FULLSTORY_OUTPUT: 'json',
    });
    const lines = result.stderr.trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '').error.code).toBe('usage');
    expect(result.status).toBe(2);
  });

  it('keeps an exit code the command set itself when a crash follows in text mode', async () => {
    const result = await runWithLateReader('exit-code-then-crash.mjs', ['help'], {
      FULLSTORY_OUTPUT: 'text',
    });
    expect(result.status).toBe(4);
  });

  it.each([
    ['suggestions', 'init'],
    ['suggestions', 'callback'],
    ['primitive-cause', 'init'],
    ['primitive-cause', 'callback'],
    ['cyclic-cause', 'init'],
    ['cyclic-cause', 'callback'],
  ])('prints a text error with odd %s from %s and keeps its code', (shape, where) => {
    const result = withPreload('odd-error-shape.mjs', ['version'], {
      FULLSTORY_OUTPUT: 'text',
      ODD_SHAPE: shape,
      ODD_WHERE: where,
    });
    expect(result.status).toBe(5);
    expect(result.stderr).toContain('Error: Odd failure.');
  });

  it.each(['exit0', 'exit6', 'error', 'throw'])(
    'keeps a failed command message and code when a callback (%s) lands during finally() in text mode',
    late => {
      const result = withPreload('callback-during-finally.mjs', ['version'], {
        FULLSTORY_OUTPUT: 'text',
        LATE: late,
      });
      expect(result.status).toBe(5);
      expect(result.stderr).toContain('main failed');
    },
  );

  it.each(['error', 'stop-throws'])(
    'prints the error JSON when a command fails with a spinner still running (%s)',
    spin => {
      const result = withPreload('spinner-left-running.mjs', ['version'], {
        FULLSTORY_OUTPUT: 'json',
        SPIN: spin,
      });
      expect(result.status).toBe(5);
      expect(JSON.parse(result.stderr.trim().split('\n').at(-1) ?? '')).toEqual({
        error: { code: 'retryable', message: 'failed while working' },
      });
    },
  );

  it.each([
    ['sigint', 130, { code: 'interrupted', message: 'Stopped with Ctrl-C.' }],
    ['callback', 1, { code: 'unexpected', message: 'late failure' }],
  ])('prints the error JSON last on %s with a spinner still running', (spin, status, error) => {
    const result = withPreload('spinner-left-running.mjs', ['version'], {
      FULLSTORY_OUTPUT: 'json',
      SPIN: spin as string,
    });
    expect(result.status).toBe(status);
    expect(JSON.parse(result.stderr.trim().split('\n').at(-1) ?? '')).toEqual({ error });
  });

  it('prints the result and exits 0 when a command leaves a spinner running', () => {
    const result = withPreload('spinner-left-running.mjs', ['version'], {
      FULLSTORY_OUTPUT: 'json',
      SPIN: 'result',
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toHaveProperty('cliVersion');
  });

  it.each([
    'circular-json',
    'undefined-json',
    'null-json',
    'string-json',
    'array-json',
    'wrong-shape-json',
    'string-error-json',
    'number-code-json',
    'no-message-json',
    'number-message-json',
    'tojson-bare',
    'throwing-json',
  ])('keeps the real error in one line when the command error JSON is %s', odd => {
    for (const command of [['version'], ['sessions', 'list']]) {
      const result = withPreload('odd-error-reporting.mjs', command, {
        FULLSTORY_OUTPUT: 'json',
        ODD: odd,
      });
      const lines = result.stderr.trim().split('\n');
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0] ?? '')).toEqual({
        error: { code: 'retryable', message: 'main failed' },
      });
      expect(result.status).toBe(5);
    }
  });

  it.each(['valid-json', 'tojson-json'])('writes custom error JSON as is (%s)', odd => {
    for (const command of [['version'], ['sessions', 'list']]) {
      const result = withPreload('odd-error-reporting.mjs', command, {
        FULLSTORY_OUTPUT: 'json',
        ODD: odd,
      });
      expect(result.stderr).toBe(
        '{"error":{"code":"retryable","message":"custom","hint":"custom hint"},"extra":1}\n',
      );
      expect(result.status).toBe(5);
    }
  });

  it('keeps the error line code when finally() throws after it', () => {
    const result = withPreload('odd-error-reporting.mjs', ['version'], {
      FULLSTORY_OUTPUT: 'json',
      ODD: 'finally-throws',
    });
    const lines = result.stderr.trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toEqual({
      error: { code: 'retryable', message: 'main failed' },
    });
    expect(result.status).toBe(5);
  });

  it('turns an exit code of 256 from outside any command into exit 1', () => {
    const result = withPreload('run-command-error.mjs', ['version'], { FULLSTORY_OUTPUT: 'text' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Outside failure.');
  });

  it('gives agents error JSON for a stray rejected promise', () => {
    const preload = fileURLToPath(new URL('./fixtures/stray-rejection.mjs', import.meta.url));
    const result = spawnSync(process.execPath, ['--import', preload, bin, 'help'], {
      encoding: 'utf8',
      env: { ...isolatedEnv(), FULLSTORY_CONFIG_DIR: configDir, CLAUDECODE: '1' },
    });
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stderr)).toEqual({
      error: { code: 'unexpected', message: 'stray failure' },
    });
  });

  it('points an unknown subcommand at its topic help', () => {
    const result = fullstory(['sessions', 'bogus', '--json'], asText);
    expect(result.status).toBe(2);
    expect(JSON.parse(result.stderr).error).toMatchObject({
      message: '"sessions bogus" is not a fullstory command.',
      hint: 'Run fullstory sessions --help to see the commands.',
    });
  });

  it('gives way to FULLSTORY_OUTPUT=text', () => {
    const result = fullstory(['sessions', 'list'], asText);
    expect(() => JSON.parse(result.stderr)).toThrow();
  });
});
