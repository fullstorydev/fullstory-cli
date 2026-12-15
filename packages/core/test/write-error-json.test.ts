import { Errors } from '@oclif/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Module = typeof import('../src/base-command.ts');

let lines: string[];
let previousExitCode: typeof process.exitCode;

beforeEach(() => {
  lines = [];
  previousExitCode = process.exitCode;
  process.exitCode = undefined;
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  }) as typeof process.stderr.write);
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = previousExitCode;
});

/** The module keeps its one-line state at module level, so every test gets a fresh copy. */
async function fresh(): Promise<Module> {
  vi.resetModules();
  return import('../src/base-command.ts');
}

const retryable = () => new Errors.CLIError('main failed', { exit: 5 });
const lineOf = (code: string, message: string) =>
  `{"error":{"code":"${code}","message":"${message}"}}\n`;

describe('writeErrorJson with a command error JSON of the wrong shape', () => {
  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a string', 'boom'],
    ['an array', []],
    ['an object without error', { message: 'no error key' }],
    ['a string error', { error: 'boom' }],
    ['a numeric code', { error: { code: 5, message: 'x' } }],
    ['no message', { error: { code: 'retryable' } }],
    ['a numeric message', { error: { code: 'retryable', message: 5 } }],
    [
      'a toJSON that returns a string',
      { error: { code: 'retryable', message: 'x' }, toJSON: () => 'bare' },
    ],
    [
      'a loop',
      (() => {
        const json: Record<string, unknown> = {};
        json.self = json;
        return json;
      })(),
    ],
  ])('keeps the real error in one line when it is %s', async (_name, json) => {
    const { writeErrorJson } = await fresh();
    expect(writeErrorJson(retryable(), json)).toBe(true);
    expect(lines).toEqual([lineOf('retryable', 'main failed')]);
    expect(process.exitCode).toBe(5);
  });
});

describe('writeErrorJson with custom error JSON', () => {
  it.each([
    [
      'a plain object',
      { error: { code: 'retryable', message: 'custom', hint: 'custom hint' }, extra: 1 },
    ],
    [
      'an object with toJSON',
      {
        toJSON: () => ({
          error: { code: 'retryable', message: 'custom', hint: 'custom hint' },
          extra: 1,
        }),
      },
    ],
  ])('writes it as is for %s', async (_name, json) => {
    const { writeErrorJson } = await fresh();
    writeErrorJson(retryable(), json);
    expect(lines).toEqual([
      '{"error":{"code":"retryable","message":"custom","hint":"custom hint"},"extra":1}\n',
    ]);
    expect(process.exitCode).toBe(5);
  });
});

describe('writeErrorJson with this.exit', () => {
  it('writes nothing and keeps the code of this.exit(n)', async () => {
    const { writeErrorJson } = await fresh();
    expect(writeErrorJson(new Errors.ExitError(6), undefined)).toBe(false);
    expect(lines).toEqual([]);
    expect(process.exitCode).toBe(6);
  });

  it('does not let this.exit(256) wrap to 0', async () => {
    const { writeErrorJson } = await fresh();
    writeErrorJson(new Errors.ExitError(256), undefined);
    expect(process.exitCode).toBe(1);
  });
});

describe('writeOneErrorPerProcess', () => {
  it('writes a second error as nothing and keeps the first line and its code', async () => {
    const { writeErrorJson, writeOneErrorPerProcess, errorLineWritten } = await fresh();
    writeOneErrorPerProcess();
    expect(errorLineWritten()).toBe(false);
    writeErrorJson(new Error('late reject'), {
      error: { code: 'unexpected', message: 'late reject' },
    });
    expect(errorLineWritten()).toBe(true);
    process.exitCode = 5;
    expect(
      writeErrorJson(retryable(), { error: { code: 'retryable', message: 'main failed' } }),
    ).toBe(true);
    expect(lines).toEqual([lineOf('unexpected', 'late reject')]);
    expect(process.exitCode).toBe(1);
  });

  it('writes every error when it was not asked for', async () => {
    const { writeErrorJson } = await fresh();
    writeErrorJson(new Error('first'), { error: { code: 'unexpected', message: 'first' } });
    process.exitCode = undefined;
    writeErrorJson(retryable(), { error: { code: 'retryable', message: 'main failed' } });
    expect(lines).toHaveLength(2);
  });
});

describe('errorJsonOf', () => {
  it('reports a value that cannot become a string without throwing', async () => {
    const { errorJsonOf } = await fresh();
    expect(errorJsonOf(Object.create(null)).error.code).toBe('unexpected');
  });
});
