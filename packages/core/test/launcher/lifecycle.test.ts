import { Errors } from '@oclif/core';
import { describe, expect, it } from 'vitest';
import { createLifecycle, type LifecycleDeps } from '../../src/launcher/lifecycle.ts';
import { FakeProcess, fakeErrorWriter, tick } from './fake-process.ts';

function setup(overrides: Partial<LifecycleDeps> = {}, format: 'json' | 'text' = 'json') {
  const env = new FakeProcess();
  const logged: unknown[] = [];
  const errorWriter = fakeErrorWriter(env);
  // The CLI always runs with the one-line rule on, so the lifecycle tests do too.
  errorWriter.writeOneErrorPerProcess();
  const deps: LifecycleDeps = {
    env,
    outputFormat: () => format,
    ...errorWriter,
    errorJsonOf: error => ({ error: { code: 'unexpected', message: (error as Error).message } }),
    errorJson: (code, message) => ({ error: { code: `exit-${code}`, message } }),
    stopSpinner: () => {},
    handle: async () => {},
    logError: error => logged.push(error),
    ...overrides,
  };
  const life = createLifecycle(deps);
  life.install();
  return { env, life, logged, deps };
}

/** The command's own failure: its error JSON goes out and its code is set, as `catch()` does. */
function commandFails(deps: LifecycleDeps, message: string, exit: number, code = 'retryable') {
  deps.writeErrorJson(new Errors.CLIError(message, { exit }), { error: { code, message } });
}

/**
 * A failed command whose error line is out and whose exit waits on a reader slow to take stderr.
 */
function failedAndDraining(
  { env, life, deps }: ReturnType<typeof setup>,
  message: string,
  exit: number,
  code = 'retryable',
) {
  env.stderr.hold = true;
  commandFails(deps, message, exit, code);
  life.exitAfterOutput(exit);
}

describe('install', () => {
  it('registers Ctrl-C first, then the crash handlers', () => {
    const { env } = setup();
    expect(env.events).toEqual(['SIGINT', 'uncaughtException', 'unhandledRejection']);
  });
});

describe('exitAfterOutput', () => {
  it('waits for both streams to drain before exiting', async () => {
    const { env, life } = setup();
    env.stdout.hold = true;
    env.stderr.hold = true;
    life.exitAfterOutput(5);
    await tick();
    expect(env.exited).toBe('never');
    expect(env.exitCode).toBe(5);
    env.stdout.release();
    await tick();
    expect(env.exited).toBe('never');
    env.stderr.release();
    await tick();
    expect(env.exited).toBe(5);
  });

  it('exits with a code set while draining, such as a later failure', async () => {
    const { env, life } = setup();
    env.stdout.hold = true;
    life.exitAfterOutput(0);
    env.exitCode = 4;
    env.stdout.release();
    await tick();
    expect(env.exited).toBe(4);
  });
});

describe('crash', () => {
  it('writes one error line and exits 1 in json mode', async () => {
    const { env } = setup();
    env.emit('unhandledRejection', new Error('boom'));
    await tick();
    expect(env.stderr.text).toBe('{"error":{"code":"unexpected","message":"boom"}}\n');
    expect(env.exited).toBe(1);
  });

  it('reports only the first of two crashes', async () => {
    const { env } = setup();
    env.emit('unhandledRejection', new Error('first'));
    env.emit('unhandledRejection', new Error('second'));
    await tick();
    expect(env.stderr.text.trim().split('\n')).toHaveLength(1);
    expect(env.stderr.text).toContain('first');
  });

  it('logs only the first of two crashes in text mode', async () => {
    const { env, logged } = setup({}, 'text');
    const first = new Error('first');
    env.emit('unhandledRejection', first);
    env.emit('unhandledRejection', new Error('second'));
    await tick();
    expect(logged).toEqual([first]);
  });

  it('silences stdout once a crash is reported', async () => {
    const { env } = setup();
    env.emit('uncaughtException', new Error('boom'));
    env.stdout.write('LATE RESULT');
    await tick();
    expect(env.stdout.text).toBe('');
  });

  it('keeps the exit code the command already set, without a second line', async () => {
    const { env } = setup();
    env.exitCode = 4;
    env.emit('unhandledRejection', new Error('late'));
    await tick();
    expect(env.stderr.text).toBe('');
    expect(env.exited).toBe(4);
  });

  it('treats this.exit(n) from a callback as an exit, not a crash', async () => {
    const { env } = setup();
    env.emit('uncaughtException', new Errors.ExitError(6));
    await tick();
    expect(env.stderr.text).toBe('');
    expect(env.exited).toBe(6);
  });

  it('keeps the code the command already set when a callback calls this.exit(n) in text mode', async () => {
    const { env } = setup({}, 'text');
    env.exitCode = 5;
    env.emit('uncaughtException', new Errors.ExitError(6));
    await tick();
    expect(env.exited).toBe(5);
  });

  it('turns this.exit(256) from a callback into exit 1, not a wrapped 0', async () => {
    const { env } = setup();
    env.emit('uncaughtException', new Errors.ExitError(256));
    await tick();
    expect(env.exited).toBe(1);
  });

  it('exits as a failure when reporting itself throws', async () => {
    const { env } = setup({
      writeErrorJson: () => {
        throw new Error('cannot report');
      },
    });
    env.emit('unhandledRejection', Object.create(null));
    await tick();
    expect(env.exited).toBe(1);
  });

  it('keeps the command’s failure code when reporting itself throws', async () => {
    const { env } = setup(
      {
        logError: () => {
          throw new Error('cannot report');
        },
      },
      'text',
    );
    env.exitCode = 3;
    env.emit('unhandledRejection', new Error('stray'));
    await tick();
    expect(env.exited).toBe(3);
  });

  it('logs the error and keeps the command’s failure code in text mode', async () => {
    const { env, logged } = setup({}, 'text');
    env.exitCode = 3;
    const error = new Error('stray');
    env.emit('unhandledRejection', error);
    await tick();
    expect(logged).toEqual([error]);
    expect(env.exited).toBe(3);
  });

  it('leaves a this.exit(n) already on its way out alone in text mode', async () => {
    const { env, life, logged } = setup({}, 'text');
    life.startedHandling(new Errors.ExitError(5));
    env.emit('unhandledRejection', new Error('late'));
    await tick();
    expect(logged).toEqual([]);
    expect(env.exited).toBe('never');
  });

  it('still calls the write callback of silenced stdout, as the second or third argument', () => {
    const { env } = setup();
    env.emit('uncaughtException', new Error('boom'));
    const called: string[] = [];
    env.stdout.write('late', () => void called.push('second'));
    env.stdout.write('late', 'utf8', () => void called.push('third'));
    expect(called).toEqual(['second', 'third']);
  });

  it('leaves the command’s own error alone in text mode', async () => {
    const { env, life, logged } = setup({}, 'text');
    life.startedHandling(new Errors.CLIError('main failed'));
    env.emit('unhandledRejection', new Error('late'));
    await tick();
    expect(logged).toEqual([]);
    expect(env.exited).toBe('never');
  });

  it('hands a late this.error() to oclif in text mode, after draining', async () => {
    const handled: Error[] = [];
    const { env, logged } = setup({ handle: async error => void handled.push(error) }, 'text');
    env.stdout.hold = true;
    env.emit('uncaughtException', new Errors.CLIError('late callback error', { exit: 3 }));
    await tick();
    expect(handled).toEqual([]);
    env.stdout.release();
    await tick();
    expect(handled.map(error => error.message)).toEqual(['late callback error']);
    // oclif shows it and exits; the crash path neither logs it nor exits on its own.
    expect(logged).toEqual([]);
    expect(env.exited).toBe('never');
  });
});

describe('handleAfterOutput', () => {
  it('keeps a crash from printing over the error it is handing to oclif', async () => {
    const handled: Error[] = [];
    const { env, life, logged } = setup(
      { handle: async error => void handled.push(error) },
      'text',
    );
    env.stdout.hold = true;
    // An error from outside any command never went through the command's catch.
    const done = life.handleAfterOutput(new Error('init failed'));
    env.emit('unhandledRejection', new Error('late'));
    env.stdout.release();
    await done;
    await tick();
    expect(logged).toEqual([]);
    expect(handled.map(error => error.message)).toEqual(['init failed']);
    expect(env.exited).toBe('never');
  });

  it('routes the exit oclif calls through the drain', async () => {
    const { env, life } = setup(
      {
        handle: async () => {
          env.exitCode = 5;
          env.exit(5);
        },
      },
      'text',
    );
    env.stdout.hold = true;
    const done = life.handleAfterOutput(new Error('failed'));
    await tick();
    expect(env.exited).toBe('never');
    env.stdout.release();
    await done;
    await tick();
    expect(env.exited).toBe(5);
  });

  it('puts the original exit back after oclif calls it', async () => {
    const { env, life } = setup({ handle: async () => void env.exit(2) }, 'text');
    const original = env.exit;
    await life.handleAfterOutput(new Error('failed'));
    expect(env.exit).toBe(original);
  });
});

describe('Ctrl-C', () => {
  it('exits 130 with error JSON in json mode', () => {
    const { env } = setup();
    env.emit('SIGINT');
    expect(env.stderr.text).toBe(
      '{"error":{"code":"exit-130","message":"Stopped with Ctrl-C."}}\n',
    );
    expect(env.exited).toBe(130);
  });

  it('only moves to a fresh line in text mode', () => {
    const { env } = setup({}, 'text');
    env.emit('SIGINT');
    expect(env.stderr.text).toBe('\n');
    expect(env.exited).toBe(130);
  });

  it('adds the newline in json mode when stderr is a terminal', () => {
    const { env } = setup();
    env.stderr.isTTY = true;
    env.emit('SIGINT');
    expect(env.stderr.text.startsWith('\n{')).toBe(true);
  });

  it('steps aside when a command has its own listener', () => {
    const { env } = setup();
    env.on('SIGINT', () => {});
    env.emit('SIGINT');
    expect(env.exited).toBe('never');
    expect(env.stderr.text).toBe('');
  });

  it.each([
    ['a retryable failure', 5, 'retryable'],
    ['a usage error', 2, 'usage'],
  ])(
    'keeps the error line of %s as the only one when Ctrl-C arrives while it drains',
    async (_name, exit, code) => {
      const context = setup();
      const { env } = context;
      failedAndDraining(context, 'main failed', exit, code);
      env.emit('SIGINT');
      // Ctrl-C exits at once with the error's code, without waiting for the reader.
      expect(env.exited).toBe(exit);
      env.stderr.release();
      await tick();
      expect(env.stderr.text).toBe(`{"error":{"code":"${code}","message":"main failed"}}\n`);
      expect(env.exited).toBe(exit);
    },
  );

  it('ends the terminal line when Ctrl-C arrives while an error line drains', async () => {
    const context = setup();
    const { env } = context;
    env.stderr.isTTY = true;
    failedAndDraining(context, 'main failed', 5);
    env.emit('SIGINT');
    expect(env.exited).toBe(5);
    env.stderr.release();
    await tick();
    expect(env.stderr.text).toBe('{"error":{"code":"retryable","message":"main failed"}}\n\n');
    expect(env.exited).toBe(5);
  });

  it.each([0, undefined])(
    'exits 1 on Ctrl-C when an error line is out and the exit code is %s',
    code => {
      const { env } = setup({ errorLineWritten: () => true });
      env.exitCode = code;
      env.emit('SIGINT');
      expect(env.exited).toBe(1);
    },
  );

  it('exits 130 on Ctrl-C after a command removed its own listener', () => {
    const { env } = setup();
    const own = () => {};
    env.on('SIGINT', own);
    env.emit('SIGINT');
    expect(env.exited).toBe('never');
    env.off('SIGINT', own);
    env.emit('SIGINT');
    expect(env.exited).toBe(130);
    expect(env.stderr.text).toContain('"message":"Stopped with Ctrl-C."');
  });
});

describe('late callbacks and crashes while output drains', () => {
  /** What oclif's `handle()` does: print the error unless it is `this.exit(n)`, then exit. */
  const oclifHandle = (env: FakeProcess) => async (error: Error) => {
    if (!(error instanceof Errors.ExitError)) env.stderr.write(`${error.message}\n`);
    env.exit((error as Errors.CLIError).oclif.exit);
  };

  it.each(['json', 'text'] as const)(
    'reports a crash after this.exit(0) in %s mode',
    async format => {
      const { env, life, logged } = setup({ handle: error => oclifHandle(env)(error) }, format);
      // this.exit(0) ended the command; handing it to oclif waits on a reader slow to take stdout.
      env.exitCode = 0;
      env.stdout.hold = true;
      const handling = life.handleAfterOutput(new Errors.ExitError(0));
      const error = new Error('late failure');
      env.emit('unhandledRejection', error);
      expect(env.exited).toBe('never');
      env.stdout.release();
      await handling;
      await tick();
      if (format === 'json') expect(env.stderr.text).toContain('late failure');
      else expect(logged).toEqual([error]);
      expect(env.exited).toBe(1);
    },
  );

  it.each(['json', 'text'] as const)(
    'keeps the code of a callback error after this.exit(0) in %s mode',
    async format => {
      const { env, life } = setup({ handle: error => oclifHandle(env)(error) }, format);
      env.exitCode = 0;
      env.stdout.hold = true;
      const handling = life.handleAfterOutput(new Errors.ExitError(0));
      env.emit('uncaughtException', new Errors.CLIError('late callback error', { exit: 3 }));
      env.stdout.release();
      await handling;
      await tick();
      expect(env.stderr.text).toContain('late callback error');
      expect(env.exited).toBe(3);
    },
  );

  it('exits with the code of a callback error that lands while an exit(0) drains, in text mode', async () => {
    const { env, life } = setup({ handle: error => oclifHandle(env)(error) }, 'text');
    env.stdout.hold = true;
    life.exitAfterOutput(0);
    env.emit('uncaughtException', new Errors.CLIError('late callback error', { exit: 3 }));
    env.stdout.release();
    await tick();
    expect(env.exited).toBe(3);
  });

  it.each([0, 6])(
    'keeps a failed command code when a callback calls this.exit(%s) later in json mode',
    async late => {
      const context = setup();
      const { env } = context;
      env.stdout.hold = true;
      failedAndDraining(context, 'the message', 5);
      env.emit('uncaughtException', new Errors.ExitError(late));
      env.stdout.release();
      env.stderr.release();
      await tick();
      expect(env.stderr.text.trim().split('\n')).toHaveLength(1);
      expect(env.exited).toBe(5);
    },
  );

  it.each([0, 6])(
    'leaves the exit to the failed command when a callback calls this.exit(%s) in text mode',
    async late => {
      let finishHandling = () => {};
      const { env, life } = setup(
        {
          // The command's own error is still on its way out, like a finally() that is awaiting.
          handle: () =>
            new Promise<void>(resolve => {
              finishHandling = () => {
                env.exitCode = 5;
                env.exit(5);
                resolve();
              };
            }),
        },
        'text',
      );
      env.stdout.hold = true;
      const handling = life.handleAfterOutput(new Errors.CLIError('the message', { exit: 5 }));
      env.emit('uncaughtException', new Errors.ExitError(late));
      env.stdout.release();
      await tick();
      expect(env.exited).toBe('never');
      finishHandling();
      await handling;
      await tick();
      expect(env.exited).toBe(5);
    },
  );
});

describe('a reader that leaves', () => {
  it('exits quietly with the code already set on EPIPE', () => {
    const { env } = setup();
    env.exitCode = 3;
    env.stdout.fail(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    expect(env.exited).toBe(3);
  });

  it('exits 0 on ECONNRESET when nothing failed', () => {
    const { env } = setup();
    env.stdout.fail(Object.assign(new Error('reset'), { code: 'ECONNRESET' }));
    expect(env.exited).toBe(0);
  });

  it('leaves the exit to the drain while one is running', async () => {
    const { env, life } = setup();
    env.stdout.hold = true;
    life.exitAfterOutput(5);
    env.stdout.fail(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    expect(env.exited).toBe('never');
    env.stdout.release();
    await tick();
    expect(env.exited).toBe(5);
  });

  it('fails loudly on any other stdout error', () => {
    const { env } = setup();
    expect(() => env.stdout.fail(Object.assign(new Error('no space'), { code: 'ENOSPC' }))).toThrow(
      'no space',
    );
  });

  it('ignores a stderr reader that left, and throws on other stderr errors', () => {
    const { env } = setup();
    env.stderr.fail(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    expect(env.exited).toBe('never');
    expect(() => env.stderr.fail(Object.assign(new Error('no space'), { code: 'ENOSPC' }))).toThrow(
      'no space',
    );
  });
});
