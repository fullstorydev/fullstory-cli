import { Command, Errors } from '@oclif/core';
import { afterEach, describe, expect, it } from 'vitest';
import { launchCLI } from '../../src/launcher/launch.ts';
import { FakeProcess, fakeErrorWriter, tick } from './fake-process.ts';

let uninstall: (() => void) | undefined;
afterEach(() => {
  uninstall?.();
  uninstall = undefined;
});

/** Fake process and fake error writer, so no real stderr, exit code or one-line state is touched. */
function launch(run: (env: FakeProcess) => Promise<unknown>, format: 'json' | 'text' = 'json') {
  const env = new FakeProcess();
  const handled: Error[] = [];
  const launched = launchCLI({
    moduleURL: 'file:///bin/run.js',
    argv: ['x'],
    env,
    run: () => run(env),
    deps: {
      outputFormat: () => format,
      stopSpinner: () => {},
      ...fakeErrorWriter(env),
      errorJsonOf: error => ({ error: { code: 'x', message: (error as Error).message } }),
      handle: async error => void handled.push(error),
    },
  });
  return { env, handled, launched };
}

describe('launchCLI', () => {
  it('passes the argv and module URL to oclif', async () => {
    const seen: unknown[] = [];
    uninstall = await launchCLI({
      moduleURL: 'file:///bin/run.js',
      argv: ['sessions', 'list'],
      env: new FakeProcess(),
      run: async (argv, url) => void seen.push(argv, url),
    });
    expect(seen).toEqual([['sessions', 'list'], 'file:///bin/run.js']);
  });

  it('registers the process handling before the command runs', async () => {
    const env = new FakeProcess();
    const registered: string[][] = [];
    uninstall = await launchCLI({
      moduleURL: 'file:///bin/run.js',
      env,
      run: async () => void registered.push(env.events),
    });
    expect(registered[0]).toEqual(['SIGINT', 'uncaughtException', 'unhandledRejection']);
  });

  it('exits after the output drains when the command left a failure code', async () => {
    const { env, launched } = launch(async fake => {
      fake.exitCode = 4;
    });
    uninstall = await launched;
    await tick();
    expect(env.exited).toBe(4);
  });

  it('leaves a successful run to exit on its own', async () => {
    const { env, launched } = launch(async () => {});
    uninstall = await launched;
    await tick();
    expect(env.exited).toBe('never');
  });

  it('writes one error line and exits with its code in json mode', async () => {
    const { env, launched } = launch(async () => {
      throw new Errors.CLIError('Command nope not found.');
    });
    uninstall = await launched;
    await tick();
    expect(env.stderr.text).toBe(
      '{"error":{"code":"x","message":"\\"nope\\" is not a fullstory command."}}\n',
    );
    expect(env.exited).toBe(2);
  });

  it('hands the error to oclif in text mode, as a usage error for an unknown command', async () => {
    const { handled, launched } = launch(async () => {
      throw new Errors.CLIError('Command nope not found.');
    }, 'text');
    uninstall = await launched;
    expect(handled).toHaveLength(1);
    expect(handled[0]?.message).toBe('"nope" is not a fullstory command.');
    expect((handled[0] as Errors.CLIError).oclif.exit).toBe(2);
  });

  it('wraps a thrown non-error so oclif still gets an Error', async () => {
    const { handled, launched } = launch(async () => {
      throw 'boom';
    }, 'text');
    uninstall = await launched;
    expect(handled[0]).toBeInstanceOf(Error);
    expect(handled[0]?.message).toBe('boom');
  });

  it('does not treat this.exit(0) as a failure in json mode', async () => {
    const { env, handled, launched } = launch(async () => {
      throw new Errors.ExitError(0);
    });
    uninstall = await launched;
    expect(env.stderr.text).toBe('');
    expect(handled).toHaveLength(1);
  });
});

describe('a crash that lands before the command runs', () => {
  it.each([
    ['an unknown command', 'Command bogus not found.'],
    ['a parse error', 'Nonexistent flag: --nope'],
  ])('writes only the crash line when it lands before %s fails', async (_name, message) => {
    const { env, launched } = launch(async fake => {
      fake.emit('unhandledRejection', new Error('early failure'));
      const error = new Errors.CLIError(message);
      (error as unknown as { parse: object }).parse = {};
      throw error;
    });
    uninstall = await launched;
    await tick();
    expect(env.stderr.text).toBe('{"error":{"code":"x","message":"early failure"}}\n');
    expect(env.exited).toBe(1);
  });
});

describe('the oclif patches', () => {
  it('are in place while launched and put back by the returned function', async () => {
    const proto = Command.prototype as unknown as { catch: unknown; jsonEnabled: unknown };
    const before = { catch: proto.catch, jsonEnabled: proto.jsonEnabled };
    const { launched } = launch(async () => {});
    uninstall = await launched;
    expect(proto.catch).not.toBe(before.catch);
    expect(proto.jsonEnabled).not.toBe(before.jsonEnabled);
    uninstall();
    uninstall = undefined;
    expect(proto.catch).toBe(before.catch);
    expect(proto.jsonEnabled).toBe(before.jsonEnabled);
  });
});
