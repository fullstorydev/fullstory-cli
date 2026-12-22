import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Config, Errors, ux } from '@oclif/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseCommand } from '../src/base-command.ts';
import { ExitCode } from '../src/exit-codes.ts';
import { FullstoryError } from '../src/http.ts';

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

async function runAsText(action: (command: Scratch) => unknown) {
  Scratch.action = action;
  // A coding agent running the tests would otherwise pick JSON.
  vi.stubEnv('FULLSTORY_OUTPUT', 'text');
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const config = await Config.load(import.meta.url);
  const command = new Scratch([], config) as unknown as { _run(): Promise<unknown> };
  await command._run();
  const written = {
    stdout: [
      ...stdout.mock.calls.map(([chunk]) => String(chunk)),
      ...consoleLog.mock.calls.map(args => `${args.join(' ')}\n`),
    ].join(''),
    stderr: [
      ...stderr.mock.calls.map(([chunk]) => String(chunk)),
      ...consoleError.mock.calls.map(args => `${args.join(' ')}\n`),
    ].join(''),
  };
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  return written;
}

// Text output can hold server text, such as a login's email or a session's page title.
describe('BaseCommand text output', () => {
  const tricky = 'me\u001b]0;title\u0007@example.test\r\nnext\tline \u001b[2J';
  const shown = 'me@example.test\nnext\tline ';

  it('keeps terminal control codes other than colors out of log', async () => {
    const result = await runAsText(command => command.log(`Logged in as ${tricky}.`));
    expect(result.stdout).toBe(`Logged in as ${shown}.\n`);
  });

  it('formats log arguments before it filters them', async () => {
    const result = await runAsText(command => command.log('%s and 100%%', tricky));
    expect(result.stdout).toBe(`${shown} and 100%\n`);
  });

  it('keeps terminal control codes other than colors out of logToStderr', async () => {
    const result = await runAsText(command => command.logToStderr(`Note: ${tricky}`));
    expect(result.stderr).toBe(`Note: ${shown}\n`);
  });

  it('keeps every part of an Error warning, and leaves the Error as it was', async () => {
    const input = new Errors.CLIError(`Careful: ${tricky}`, {
      code: 'E_\u001b[2JPROBE',
      suggestions: [`Do the next ${tricky} step.`],
    });
    // oclif's own `this.error()` sets ref this way; the constructor drops it.
    Object.assign(input, { ref: 'https://example.test/help\u0007' });
    input.cause = new Error(`Because \u001b[2J of this.`);
    const result = await runAsText(command => {
      command.warn(input);
    });
    expect(result.stderr).toContain('Careful: me@example.test');
    expect(result.stderr).toContain('Code: E_PROBE');
    expect(result.stderr).toContain('Try this: Do the next me@example.test');
    expect(result.stderr).toContain('Reference: https://example.test/help ');
    expect(result.stderr).toContain('Caused by: Error: Because  of this.');
    for (const control of ['\u001b', '\u0007', '\r']) expect(result.stderr).not.toContain(control);
    expect(input.message).toBe(`Careful: ${tricky}`);
    expect(input.suggestions).toEqual([`Do the next ${tricky} step.`]);
    expect(input.code).toBe('E_\u001b[2JPROBE');
    expect((input.cause as Error).message).toBe('Because \u001b[2J of this.');
  });

  // A timeout puts a DOMException in the cause, whose getters throw on any other object.
  it('warns with an Error whose cause is a DOMException', async () => {
    const input = new Error(`Careful: ${tricky}`, {
      cause: new DOMException('The operation timed out \u001b[2J.', 'TimeoutError'),
    });
    const result = await runAsText(command => {
      command.warn(input);
    });
    expect(result.stderr).toContain('Careful: me@example.test');
    expect(result.stderr).toContain('Caused by: TimeoutError: The operation timed out .');
  });

  it.each([
    ['a string', `Careful: ${tricky}`],
    ['an Error', new Error(`Careful: ${tricky}`)],
  ])(
    'keeps terminal control codes other than colors out of a warning given %s',
    async (_name, input) => {
      const result = await runAsText(command => {
        command.warn(input);
      });
      expect(result.stderr).toContain('Careful: me@example.test');
      for (const control of ['\u001b', '\u0007', '\r'])
        expect(result.stderr).not.toContain(control);
    },
  );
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
      // Set before oclif exits, so an early EPIPE exit keeps it too.
      expect(result.exitCode).toBe(code);
    },
  );

  it.each([
    [3, ExitCode.Auth, 'auth'],
    [0, ExitCode.Unexpected, 'unexpected'],
    [256, ExitCode.Unexpected, 'unexpected'],
    [-1, ExitCode.Unexpected, 'unexpected'],
    ['3', ExitCode.Unexpected, 'unexpected'],
  ])('reads an exitCode field of %j as exit %i', async (exitCode, expected, code) => {
    const result = await runAsJson(() => {
      throw Object.assign(new Error('Broken.'), { exitCode });
    });
    expect(result.exitCode).toBe(expected);
    expect(JSON.parse(result.stderr).error.code).toBe(code);
  });

  it('treats this.exit(256) as unexpected rather than letting it wrap to 0', async () => {
    const result = await runAsJson(command => command.exit(256));
    expect(result.exitCode).toBe(ExitCode.Unexpected);
  });

  it('reads the message of a thrown plain object', async () => {
    const result = await runAsJson(() => {
      throw { message: 'Plain failure.', exitCode: ExitCode.Retryable };
    });
    expect(JSON.parse(result.stderr).error).toEqual({
      code: 'retryable',
      message: 'Plain failure.',
    });
  });

  it('takes the hint of an error that has one, and ignores a hint that is not text', async () => {
    const withHint = await runAsJson(() => {
      throw Object.assign(new Error('Hinted.'), { hint: 'Do this.', suggestions: ['Not this.'] });
    });
    expect(JSON.parse(withHint.stderr).error).toEqual({
      code: 'unexpected',
      message: 'Hinted.',
      hint: 'Do this.',
    });
    const emptyHint = await runAsJson(() => {
      throw Object.assign(new Error('Empty hint.'), { hint: '', suggestions: ['Try this.'] });
    });
    expect(JSON.parse(emptyHint.stderr).error).toEqual({
      code: 'unexpected',
      message: 'Empty hint.',
      hint: 'Try this.',
    });
    const oddHint = await runAsJson(() => {
      throw Object.assign(new Error('Odd hint.'), { hint: 42, suggestions: ['Try this.'] });
    });
    expect(JSON.parse(oddHint.stderr).error).toEqual({
      code: 'unexpected',
      message: 'Odd hint.',
      hint: 'Try this.',
    });
  });

  it('keeps the message when suggestions is not a list of strings', async () => {
    const result = await runAsJson(() => {
      throw Object.assign(new Error('Odd failure.'), { suggestions: 'Try again.' });
    });
    expect(JSON.parse(result.stderr).error).toEqual({
      code: 'unexpected',
      message: 'Odd failure.',
    });
  });

  it('stops a running spinner before writing the error JSON', async () => {
    const result = await runAsJson(command => {
      ux.action.start('working');
      command.error('Failed while working.', { exit: ExitCode.Retryable });
    });
    expect(ux.action.running).toBe(false);
    expect(JSON.parse(result.stderr.trim().split('\n').at(-1) ?? '')).toEqual({
      error: { code: 'retryable', message: 'Failed while working.' },
    });
  });

  it('keeps server text as is in JSON, which escapes control codes', async () => {
    const result = await runAsJson(() => {
      throw new FullstoryError('Failed \u001b[2J here.', { exitCode: ExitCode.InvalidSpec });
    });
    expect(result.stderr).toContain('Failed \\u001b[2J here.');
  });

  // Terminals act on 8-bit control characters, which JSON.stringify leaves as they are.
  it('escapes 8-bit control characters in the error line', async () => {
    const result = await runAsJson(() => {
      throw new FullstoryError('Failed \u009b2J \u009d0;title\u009c here.', {
        exitCode: ExitCode.InvalidSpec,
      });
    });
    expect(result.stderr).toContain('Failed \\u009b2J \\u009d0;title\\u009c here.');
    expect(result.stderr).not.toMatch(/[\u0080-\u009f]/);
    expect(JSON.parse(result.stderr).error.message).toBe(
      'Failed \u009b2J \u009d0;title\u009c here.',
    );
  });

  it('escapes 8-bit control characters in the result', async () => {
    const result = await runAsJson(() => ({ title: 'a\u009b2Jb' }));
    expect(result.stdout).toContain('a\\u009b2Jb');
    expect(JSON.parse(result.stdout)).toEqual({ title: 'a\u009b2Jb' });
  });

  it('escapes 8-bit control characters in colored JSON on a terminal', async () => {
    class AtTerminal extends Scratch {
      protected override get terminal() {
        return { stdinIsTTY: true, stdoutIsTTY: true };
      }
    }
    vi.stubEnv('FULLSTORY_AGENT', '0');
    vi.stubEnv('CI', 'false');
    vi.stubEnv('FULLSTORY_NO_UPDATE_CHECK', '1');
    Scratch.action = () => ({ title: 'a\u009b2Jb' });
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const config = await Config.load(import.meta.url);
    const command = new AtTerminal(['--json'], config) as unknown as { _run(): Promise<unknown> };
    await command._run();
    const written = [
      ...stdout.mock.calls.map(([chunk]) => String(chunk)),
      ...consoleLog.mock.calls.map(args => args.join(' ')),
    ].join('');
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    expect(written).toContain('\\u009b2Jb');
    expect(written).not.toMatch(/[\u0080-\u009f]/);
  });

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
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const spies = [
      stderr,
      vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation((_url, init) => fetchLatest(init?.signal ?? undefined)),
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true),
      vi.spyOn(console, 'log').mockImplementation(() => undefined),
    ];
    const config = await Config.load(import.meta.url);
    Object.assign(config, { version: '1.0.0', cacheDir });
    const command = new AtTerminal([], config) as unknown as { _run(): Promise<unknown> };
    await command._run().catch(() => undefined);
    const written = stderr.mock.calls.map(([chunk]) => String(chunk)).join('');
    for (const spy of spies) spy.mockRestore();
    return written;
  }

  const latest = (version: string) => async () => new Response(JSON.stringify({ latest: version }));
  const hanging = (signal: AbortSignal | undefined) =>
    // Like fetch: rejects once aborted, even if the signal was aborted before the call.
    new Promise<Response>((_resolve, reject) => {
      if (signal?.aborted) reject(signal.reason);
      signal?.addEventListener('abort', () => reject(signal.reason));
    });

  it('prints the notice after a successful command and records it', async () => {
    const stderr = await runAtTerminal(() => 'done', latest('2.0.0'));
    expect(stderr).toContain('Fullstory CLI 2.0.0 is available');
    expect(JSON.parse(readFileSync(statePath(), 'utf8')).notifiedAt).toEqual(expect.any(Number));
  });

  it('keeps this.exit(0) quiet in text mode', async () => {
    Scratch.action = command => command.exit(0);
    const config = await Config.load(import.meta.url);
    const command = new Scratch([], config) as unknown as { _run(): Promise<unknown> };
    const error = await command._run().then(
      () => undefined,
      (caught: { oclif: { exit: number } }) => caught,
    );
    expect(error?.oclif.exit).toBe(0);
  });

  it.each([
    ['an exitCode of "nope"', Object.assign(new Error('Broken.'), { exitCode: 'nope' }), 'Broken.'],
    ['an exitCode of 2.5', Object.assign(new Error('Broken.'), { exitCode: 2.5 }), 'Broken.'],
    ['undefined', undefined, 'undefined'],
    ['a plain object', { message: 'Plain failure.' }, 'Plain failure.'],
    ['an oclif exit of 1.5', new Errors.CLIError('Broken.', { exit: 1.5 }), 'Broken.'],
  ])('keeps the message in text mode for a throw of %s', async (_name, thrown, message) => {
    Scratch.action = () => {
      throw thrown;
    };
    const config = await Config.load(import.meta.url);
    const command = new Scratch([], config) as unknown as { _run(): Promise<unknown> };
    const error = await command._run().then(
      () => undefined,
      (caught: Error) => caught,
    );
    expect(error?.message).toBe(message);
    expect(process.exitCode).toBe(1);
  });

  it.each([
    ['with a hint', { hint: 'Log in.' }, ['Log in.']],
    ['without a hint', {}, undefined],
  ])('gives oclif a FullstoryError %s in text mode', async (_name, options, suggestions) => {
    Scratch.action = () => {
      throw new FullstoryError('Nope.', { exitCode: ExitCode.Auth, ...options });
    };
    const config = await Config.load(import.meta.url);
    const command = new Scratch([], config) as unknown as { _run(): Promise<unknown> };
    const error = await command._run().then(
      () => undefined,
      (caught: Errors.CLIError) => caught,
    );
    expect(error?.message).toBe('Nope.');
    expect(error?.suggestions).toEqual(suggestions);
    expect(error?.oclif.exit).toBe(ExitCode.Auth);
  });

  it('counts this.exit(0) as success', async () => {
    const stderr = await runAtTerminal(command => command.exit(0), latest('2.0.0'));
    expect(stderr).toContain('Fullstory CLI 2.0.0 is available');
  });

  it('shows a failing command error at once even if the update check never finishes', async () => {
    // Stands in for blocked file I/O: ignores the abort and never settles.
    const stuck = () => new Promise<Response>(() => undefined);
    const started = Date.now();
    await runAtTerminal(command => command.error('Busy.', { exit: ExitCode.Retryable }), stuck);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('counts a falsy throw as a failure', async () => {
    const stderr = await runAtTerminal(() => {
      throw undefined;
    }, latest('2.0.0'));
    expect(stderr).not.toContain('is available');
  });

  it('with a slow registry, shows the cached version and tries again an hour later', async () => {
    writeFileSync(statePath(), JSON.stringify({ checkedAt: 0, latest: '2.0.0' }));
    // The exit timer for a lingering DNS lookup would end the test run.
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const started = Date.now();
    const stderr = await runAtTerminal(() => 'done', hanging);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(stderr).toContain('Fullstory CLI 2.0.0 is available');
    const { checkedAt } = JSON.parse(readFileSync(statePath(), 'utf8'));
    expect(started - checkedAt).toBeGreaterThan(22 * 60 * 60 * 1000);
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(exit).toHaveBeenCalled();
    exit.mockRestore();
  });

  it('after a failed command, prints no notice and retries on the next run', async () => {
    const stderr = await runAtTerminal(
      command => command.error('Busy.', { exit: ExitCode.Retryable }),
      hanging,
    );
    expect(stderr).not.toContain('is available');
    expect(JSON.parse(readFileSync(statePath(), 'utf8')).checkedAt).toBeUndefined();
  });
});

// Error text can hold server text, such as a tool's error message.
describe('BaseCommand text errors', () => {
  beforeEach(() => {
    for (const [name, value] of Object.entries({
      FULLSTORY_OUTPUT: 'text',
      FULLSTORY_AGENT: '0',
      CI: 'false',
      FULLSTORY_NO_UPDATE_CHECK: '1',
    })) {
      vi.stubEnv(name, value);
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    [
      'a FullstoryError',
      new FullstoryError('Failed.\r\nline \u001b[31mred\u001b]0;title\u0007', {
        exitCode: ExitCode.InvalidSpec,
        hint: 'Fix \u001b[2Jit.',
      }),
    ],
    [
      'a CLIError',
      new Errors.CLIError('Failed.\r\nline \u001b[31mred\u001b]0;title\u0007', {
        exit: ExitCode.InvalidSpec,
        suggestions: ['Fix \u001b[2Jit.'],
      }),
    ],
  ])(
    'keeps terminal control codes other than colors out of %s in text mode',
    async (_name, thrown) => {
      Scratch.action = () => {
        throw thrown;
      };
      const config = await Config.load(import.meta.url);
      const command = new Scratch([], config) as unknown as { _run(): Promise<unknown> };
      const error = await command._run().then(
        () => undefined,
        (caught: Errors.CLIError) => caught,
      );
      expect(error?.message).toBe('Failed.\nline \u001b[31mred');
      expect(error?.suggestions).toEqual(['Fix it.']);
      expect(error?.oclif.exit).toBe(ExitCode.InvalidSpec);
    },
  );

  it('keeps terminal control codes other than colors out of the causes oclif prints', async () => {
    const thrown = new Errors.CLIError('Failed.', { exit: ExitCode.InvalidSpec });
    thrown.cause = new Error('Because \u001b[2J of this.', {
      cause: { name: 'Plain\u001b[2J', message: 'And \u0007 this.' },
    });
    Object.assign(thrown, { name: 'Named\u0007', ref: 'https://example.test/\u001b[2J' });
    Scratch.action = () => {
      throw thrown;
    };
    const config = await Config.load(import.meta.url);
    const command = new Scratch([], config) as unknown as { _run(): Promise<unknown> };
    const error = await command._run().then(
      () => undefined,
      (caught: Error) => caught,
    );
    const cause = error?.cause as Error;
    expect(cause.message).toBe('Because  of this.');
    expect(cause.cause).toEqual({ name: 'Plain', message: 'And   this.' });
    expect(error?.name).toBe('Named ');
    expect((error as { ref?: string } | undefined)?.ref).toBe('https://example.test/');
  });

  it.each([
    [
      'a DOMException cause',
      new Errors.CLIError('Failed.', { exit: ExitCode.Retryable }),
      new DOMException('Timed out \u0007.', 'TimeoutError'),
    ],
    ['a thrown DOMException', new DOMException('Aborted \u0007.', 'AbortError'), undefined],
  ])('keeps the error readable in text mode with %s', async (_name, thrown, cause) => {
    if (cause) thrown.cause = cause;
    Scratch.action = () => {
      throw thrown;
    };
    const config = await Config.load(import.meta.url);
    const command = new Scratch([], config) as unknown as { _run(): Promise<unknown> };
    const error = await command._run().then(
      () => undefined,
      (caught: Error) => caught,
    );
    const shown = (cause ?? thrown) === thrown ? error : (error?.cause as Error);
    expect(shown?.name).toBe((cause ?? thrown).name);
    expect(shown?.message).toMatch(/^(Timed out|Aborted) {2}\.$/);
    expect(shown instanceof DOMException).toBe(cause === undefined);
  });

  it('keeps terminal control codes other than colors out of the stack oclif prints in debug mode', async () => {
    const thrown = new Error('Broke \u001b[2J here.');
    Scratch.action = () => {
      throw thrown;
    };
    const config = await Config.load(import.meta.url);
    const command = new Scratch([], config) as unknown as { _run(): Promise<unknown> };
    const error = await command._run().then(
      () => undefined,
      (caught: Error) => caught,
    );
    expect(error?.stack).toContain('Broke  here.');
    expect(thrown.stack).toContain('\u001b[2J');
  });

  it('keeps the colors oclif gives its own messages, as in a flag error', async () => {
    const dimmed = 'The following error occurred:\n  \u001b[2mMissing required flag org\u001b[22m';
    Scratch.action = () => {
      throw new Errors.CLIError(dimmed, { exit: ExitCode.Usage });
    };
    const config = await Config.load(import.meta.url);
    const command = new Scratch([], config) as unknown as { _run(): Promise<unknown> };
    const error = await command._run().then(
      () => undefined,
      (caught: Error) => caught,
    );
    expect(error?.message).toBe(dimmed);
  });

  it('keeps terminal control codes other than colors out of any error in text mode', async () => {
    Scratch.action = () => {
      throw new Error('Broke \u001b[2J here.');
    };
    const config = await Config.load(import.meta.url);
    const command = new Scratch([], config) as unknown as { _run(): Promise<unknown> };
    const error = await command._run().then(
      () => undefined,
      (caught: Error) => caught,
    );
    expect(error?.message).toBe('Broke  here.');
  });
});

describe('BaseCommand welcome banner', () => {
  const stubbed: Array<() => void> = [];

  function stubTty(stream: NodeJS.ReadStream | NodeJS.WriteStream, props: Record<string, unknown>) {
    for (const [name, value] of Object.entries(props)) {
      const original = Object.getOwnPropertyDescriptor(stream, name);
      Object.defineProperty(stream, name, { value, configurable: true, writable: true });
      stubbed.push(() => {
        if (original) Object.defineProperty(stream, name, original);
        else delete (stream as unknown as Record<string, unknown>)[name];
      });
    }
  }

  afterEach(() => {
    for (const restore of stubbed.splice(0)) restore();
    vi.unstubAllEnvs();
  });

  // Runs the command as a person would see it, and returns what reached stderr.
  async function stderrFor(argv: string[]) {
    Scratch.action = () => undefined;
    for (const name of ['CLAUDECODE', 'CLAUDE_CODE', 'AI_AGENT', 'FULLSTORY_OUTPUT']) {
      vi.stubEnv(name, '');
    }
    // A blank CI falls back to markers like GITHUB_ACTIONS, so say no outright.
    vi.stubEnv('CI', 'false');
    vi.stubEnv('FULLSTORY_AGENT', '0');
    vi.stubEnv('FULLSTORY_NO_UPDATE_CHECK', '1');
    vi.stubEnv('FULLSTORY_NO_BANNER', '');
    // SSH skips the terminal query, which a fake TTY can't answer.
    vi.stubEnv('SSH_TTY', '1');
    vi.stubEnv('NO_COLOR', '1');
    // The banner needs a UTF-8 locale for its block characters.
    vi.stubEnv('LC_ALL', 'en_US.UTF-8');
    stubTty(process.stdin, { isTTY: true });
    stubTty(process.stdout, { isTTY: true });
    stubTty(process.stderr, { isTTY: true, columns: 200 });
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const config = await Config.load(import.meta.url);
    const command = new Scratch(argv, config) as unknown as { _run(): Promise<unknown> };
    await command._run();
    const written = stderr.mock.calls.map(([chunk]) => String(chunk)).join('');
    // The banner is for stderr only; stdout stays clean for output.
    expect(stdout.mock.calls.map(([chunk]) => String(chunk)).join('')).not.toMatch(/\d+\.\d+/);
    vi.restoreAllMocks();
    return written;
  }

  it('prints the banner once for a normal run', async () => {
    const written = await stderrFor([]);
    expect(written.split('\n')).toHaveLength(10);
    expect(written).toMatch(/v?\d+\.\d+\.\d+/);
  });

  it('prints nothing with --no-banner', async () => {
    expect(await stderrFor(['--no-banner'])).toBe('');
  });

  it('prints nothing with --json', async () => {
    expect(await stderrFor(['--json'])).toBe('');
  });
});
