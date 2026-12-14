import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Config } from '@oclif/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseCommand } from '../src/base-command.ts';
import { ExitCode } from '../src/exit-codes.ts';

class Scratch extends BaseCommand {
  static override enableJsonFlag = true;
  static action: (command: Scratch) => unknown = () => undefined;
  async run(): Promise<unknown> {
    await this.parse(Scratch);
    return Scratch.action(this);
  }
}

async function runAsJson(action: (command: Scratch) => unknown) {
  Scratch.action = action;
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  // oclif writes warnings with console.error, which vitest captures on its own.
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const config = await Config.load(import.meta.url);
  // `_run` is what oclif calls: it adds catch and finally around `run`.
  const command = new Scratch(['--json'], config) as unknown as { _run(): Promise<unknown> };
  const error = await command._run().then(
    () => undefined,
    (caught: { oclif: { exit: number } }) => caught,
  );
  const written = {
    stdout: stdout.mock.calls.map(([chunk]) => String(chunk)).join(''),
    stderr: [
      ...stderr.mock.calls.map(([chunk]) => String(chunk)),
      ...consoleError.mock.calls.map(args => `${args.join(' ')}\n`),
    ].join(''),
    exitCode: process.exitCode,
    error,
  };
  vi.restoreAllMocks();
  process.exitCode = undefined;
  return written;
}

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe('BaseCommand in JSON mode', () => {
  it('writes error JSON to stderr only', async () => {
    const result = await runAsJson(command =>
      command.error('Nope.', { exit: ExitCode.Auth, suggestions: ['Log in.'] }),
    );
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr)).toEqual({
      error: { code: 'auth', message: 'Nope.', hint: 'Log in.' },
    });
    expect(result.exitCode).toBe(ExitCode.Auth);
  });

  it.each([ExitCode.Success, ExitCode.Pending])(
    'prints nothing for this.exit(%i) and keeps its code',
    async code => {
      const result = await runAsJson(command => command.exit(code));
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe('');
      expect(result.error?.oclif.exit).toBe(code);
    },
  );

  it('keeps warnings and logToStderr on stderr', async () => {
    const result = await runAsJson(command => {
      command.warn('Careful.');
      command.logToStderr('Working %s', 'on it');
      return { ok: true };
    });
    expect(result.stderr).toContain('Careful.');
    expect(result.stderr).toContain('Working on it');
    expect(JSON.parse(result.stdout)).toEqual({ ok: true });
  });
});

describe('BaseCommand update check', () => {
  class AtTerminal extends Scratch {
    protected override get terminal() {
      return { stdinIsTTY: true, stdoutIsTTY: true };
    }
  }

  let cacheDir: string;
  const statePath = () => join(cacheDir, 'update-check.json');

  beforeEach(() => {
    cacheDir = mkdtempSync(join(tmpdir(), 'fullstory-base-'));
    for (const [name, value] of Object.entries({
      FULLSTORY_OUTPUT: 'text',
      FULLSTORY_AGENT: '0',
      CI: 'false',
      FULLSTORY_NO_UPDATE_CHECK: '',
      npm_command: '',
    })) {
      vi.stubEnv(name, value);
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(cacheDir, { recursive: true, force: true });
  });

  async function runAtTerminal(
    action: (command: Scratch) => unknown,
    fetchLatest: (signal: AbortSignal | undefined) => Promise<Response>,
  ) {
    Scratch.action = action;
    vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) =>
      fetchLatest(init?.signal ?? undefined),
    );
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const config = await Config.load(import.meta.url);
    Object.assign(config, { version: '1.0.0', cacheDir });
    const command = new AtTerminal([], config) as unknown as { _run(): Promise<unknown> };
    await command._run().catch(() => undefined);
    const written = stderr.mock.calls.map(([chunk]) => String(chunk)).join('');
    vi.restoreAllMocks();
    return written;
  }

  const latest = (version: string) => async () => new Response(JSON.stringify({ latest: version }));

  it('prints the notice after a successful command and records it', async () => {
    const stderr = await runAtTerminal(() => 'done', latest('2.0.0'));
    expect(stderr).toContain('Fullstory CLI 2.0.0 is available');
    expect(JSON.parse(readFileSync(statePath(), 'utf8')).notifiedAt).toEqual(expect.any(Number));
  });

  it('after a failed command, prints no notice and retries on the next run', async () => {
    const hanging = (signal: AbortSignal | undefined) =>
      // Like fetch: rejects once aborted, even if the signal was aborted before the call.
      new Promise<Response>((_resolve, reject) => {
        if (signal?.aborted) reject(signal.reason);
        signal?.addEventListener('abort', () => reject(signal.reason));
      });
    const stderr = await runAtTerminal(
      command => command.error('Busy.', { exit: ExitCode.Retryable }),
      hanging,
    );
    expect(stderr).not.toContain('is available');
    expect(JSON.parse(readFileSync(statePath(), 'utf8')).checkedAt).toBeUndefined();
  });
});
