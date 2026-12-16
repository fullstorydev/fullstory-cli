import { Command, Errors } from '@oclif/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExitCode } from '../../src/exit-codes.ts';
import { type LaunchOptions, launchCLI } from '../../src/launcher/launch.ts';
import { errorJson } from '../../src/output.ts';
import { FakeProcess, fakeErrorWriter, tick } from './fake-process.ts';

let uninstall: (() => void) | undefined;
afterEach(() => {
  uninstall?.();
  uninstall = undefined;
  vi.restoreAllMocks();
});

/** Fake process and fake error writer, so no real stderr, exit code or one-line state is touched. */
function launch(
  run: (env: FakeProcess, writer: ReturnType<typeof fakeErrorWriter>) => Promise<unknown>,
  format: 'json' | 'text' = 'json',
  extraDeps: LaunchOptions['deps'] = {},
) {
  const env = new FakeProcess();
  const writer = fakeErrorWriter(env);
  const handled: Error[] = [];
  const launched = launchCLI({
    moduleURL: 'file:///bin/run.js',
    argv: ['x'],
    env,
    run: () => run(env, writer),
    deps: {
      outputFormat: () => format,
      stopSpinner: () => {},
      ...writer,
      errorJsonOf: error => ({ error: { code: 'x', message: (error as Error).message } }),
      handle: async error => void handled.push(error),
      ...extraDeps,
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

  it('takes the process only through env, not deps', () => {
    const options: LaunchOptions = {
      moduleURL: 'file:///bin/run.js',
      // A type check: `pnpm typecheck` fails here if `deps` accepts `env`. Vitest can't see it.
      // @ts-expect-error launchCLI reads the exit code from `env`, so `deps` can't replace it.
      deps: { env: new FakeProcess() },
    };
    expect(options.deps).toBeDefined();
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

  it('calls stopSpinner after the command is done', async () => {
    const order: string[] = [];
    const { launched } = launch(async () => void order.push('ran'), 'json', {
      stopSpinner: () => void order.push('stopSpinner'),
    });
    uninstall = await launched;
    expect(order[0]).toBe('ran');
    expect(order).toContain('stopSpinner');
  });

  it('returns only after a slow reader has taken the output', async () => {
    const { env, launched } = launch(async fake => {
      fake.stdout.hold = true;
      fake.stdout.write('result');
    });
    let returned = false;
    void launched.then(undo => {
      uninstall = undo;
      returned = true;
    });
    await tick();
    expect(returned).toBe(false);
    env.stdout.release();
    await launched;
    expect(returned).toBe(true);
  });

  it('writes one error line and exits with its code in json mode', async () => {
    const { env, launched } = launch(async fake => {
      // oclif's own catch sets 1 before the error reaches launchCLI.
      fake.exitCode = 1;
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

  it('waits for a slow stderr reader before exiting with the error code in json mode', async () => {
    const { env, launched } = launch(async fake => {
      fake.stderr.hold = true;
      throw new Errors.CLIError('Command nope not found.');
    });
    uninstall = await launched;
    await tick();
    expect(env.exited).toBe('never');
    env.stderr.release();
    await tick();
    expect(env.exited).toBe(2);
  });
});

describe('an error thrown out of run', () => {
  it.each(['json', 'text'] as const)(
    'hands this.exit(0) to oclif only after stdout drains, in %s mode',
    async format => {
      const { env, handled, launched } = launch(async fake => {
        fake.stdout.hold = true;
        throw new Errors.ExitError(0);
      }, format);
      void launched.then(undo => {
        uninstall = undo;
      });
      await tick();
      expect(handled).toEqual([]);
      env.stdout.release();
      await launched;
      expect(handled).toHaveLength(1);
    },
  );

  it('keeps a late crash from printing over the error it hands to oclif, in text mode', async () => {
    const logged: unknown[] = [];
    const { env, handled, launched } = launch(
      async fake => {
        fake.stdout.hold = true;
        throw new Errors.CLIError('failed', { exit: 3 });
      },
      'text',
      { logError: error => void logged.push(error) },
    );
    void launched.then(undo => {
      uninstall = undo;
    });
    await tick();
    expect(handled).toEqual([]);
    env.emit('unhandledRejection', new Error('late'));
    env.stdout.release();
    await launched;
    expect(logged).toEqual([]);
    expect(handled).toHaveLength(1);
  });
});

describe('the default helpers', () => {
  it('shows a crash through console.error in text mode', async () => {
    const shown = vi.spyOn(console, 'error').mockImplementation(() => {});
    const crash = new Error('late failure');
    const { env, launched } = launch(async fake => {
      fake.emit('unhandledRejection', crash);
    }, 'text');
    uninstall = await launched;
    await tick();
    expect(shown).toHaveBeenCalledWith(crash);
    expect(env.exited).toBe(1);
  });

  it("keeps the default writer's error line as the only one when Ctrl-C arrives", async () => {
    const written = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const previousExitCode = process.exitCode;
    const env = new FakeProcess();
    uninstall = await launchCLI({
      moduleURL: 'file:///bin/run.js',
      argv: ['x'],
      env,
      run: async () => {
        env.stderr.hold = true;
        throw new Errors.CLIError('failed', { exit: 5 });
      },
      deps: { outputFormat: () => 'json', stopSpinner: () => {}, handle: async () => {} },
    });
    // The real writer set the test runner's own exit code; put it back.
    process.exitCode = previousExitCode;
    env.emit('SIGINT');
    expect(written).toHaveBeenCalledTimes(1);
    expect(env.stderr.text).toBe('');
    // Ctrl-C adds no second line and doesn't exit 130. It exits 1 here, not 5, because the real
    // writer set the real process's exit code, not the fake's.
    expect(env.exited).toBe(1);
  });
});

describe('a crash that lands before the command runs', () => {
  const crashLine = '{"error":{"code":"x","message":"early failure"}}\n';

  // `fullstory bogus` and `fullstory --json sessions list`: oclif's command_not_found hook reports
  // the usage error through the shared writer in JSON mode, and `run` resolves.
  it.each([
    ['an unknown command', '"bogus" is not a fullstory command.'],
    ['flags before the command', 'Flags go after the command name.'],
  ])(
    'writes only the crash line when it lands before the usage error for %s',
    async (_shape, message) => {
      const { env, launched } = launch(async (fake, writer) => {
        fake.emit('unhandledRejection', new Error('early failure'));
        writer.writeErrorJson(
          { exitCode: ExitCode.Usage },
          errorJson(ExitCode.Usage, message, 'Run fullstory --help to see the commands.'),
        );
      });
      uninstall = await launched;
      await tick();
      expect(env.stderr.text).toBe(crashLine);
      expect(env.exited).toBe(1);
    },
  );

  // `fullstory help bogus`: the built-in help command throws oclif's own not-found error.
  it('writes only the crash line when it lands before help fails to find a command', async () => {
    const { env, launched } = launch(async fake => {
      fake.emit('unhandledRejection', new Error('early failure'));
      throw new Errors.CLIError('Command bogus not found.');
    });
    uninstall = await launched;
    await tick();
    expect(env.stderr.text).toBe(crashLine);
    expect(env.exited).toBe(1);
  });
});

describe('an error after the error line is out', () => {
  it("writes nothing more and exits with the first line's code", async () => {
    // The later error is a usage error (2), so only the first line's code (5) can give 5.
    const firstLine = '{"error":{"code":"retryable","message":"first"}}\n';
    const { env, launched } = launch(async (_fake, writer) => {
      writer.writeErrorJson(new Errors.CLIError('first', { exit: ExitCode.Retryable }), {
        error: { code: 'retryable', message: 'first' },
      });
      throw new Errors.CLIError('Command bogus not found.');
    });
    uninstall = await launched;
    await tick();
    expect(env.stderr.text).toBe(firstLine);
    expect(env.exited).toBe(ExitCode.Retryable);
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
