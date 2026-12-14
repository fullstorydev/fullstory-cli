import { Config } from '@oclif/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
