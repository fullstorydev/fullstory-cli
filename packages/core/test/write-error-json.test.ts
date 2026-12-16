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
    ['is undefined', undefined],
    ['is null', null],
    ['is a string', 'boom'],
    ['is an array', []],
    ['has no error key', { message: 'no error key' }],
    ['has a string error', { error: 'boom' }],
    ['has a numeric code', { error: { code: 5, message: 'x' } }],
    ['has no message', { error: { code: 'retryable' } }],
    ['has a numeric message', { error: { code: 'retryable', message: 5 } }],
    [
      'has a toJSON that returns a string',
      { error: { code: 'retryable', message: 'x' }, toJSON: () => 'bare' },
    ],
    [
      'refers to itself',
      (() => {
        const json: Record<string, unknown> = {};
        json.self = json;
        return json;
      })(),
    ],
  ])('keeps the real error in one line when the error JSON %s', async (_name, json) => {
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

  it('keeps a failure code that is already set', async () => {
    const { writeErrorJson } = await fresh();
    process.exitCode = 5;
    writeErrorJson(new Errors.ExitError(6), undefined);
    expect(process.exitCode).toBe(5);
  });
});

describe('writeErrorJson and an exit code that is set already', () => {
  it('writes the line and keeps that code', async () => {
    const { writeErrorJson } = await fresh();
    process.exitCode = 3;
    writeErrorJson(retryable(), { error: { code: 'retryable', message: 'main failed' } });
    expect(lines).toEqual([lineOf('retryable', 'main failed')]);
    expect(process.exitCode).toBe(3);
  });
});

describe('writeOneErrorPerProcess', () => {
  it('writes nothing for a second error and keeps the first line and its code', async () => {
    const { writeErrorJson, writeOneErrorPerProcess, errorLineWritten } = await fresh();
    writeOneErrorPerProcess();
    expect(errorLineWritten()).toBe(false);
    writeErrorJson(new Error('early crash'), {
      error: { code: 'unexpected', message: 'early crash' },
    });
    expect(errorLineWritten()).toBe(true);
    process.exitCode = 5;
    expect(
      writeErrorJson(retryable(), { error: { code: 'retryable', message: 'main failed' } }),
    ).toBe(true);
    expect(lines).toEqual([lineOf('unexpected', 'early crash')]);
    expect(process.exitCode).toBe(1);
  });

  it('writes every error until writeOneErrorPerProcess is called', async () => {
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
    expect(errorJsonOf(Object.create(null)).error).toEqual({
      code: 'unexpected',
      message: 'Unknown error.',
    });
  });

  it('keeps only the string suggestions as the hint', async () => {
    const { errorJsonOf } = await fresh();
    const error = Object.assign(new Error('x'), { suggestions: ['Try this.', 5, 'Or that.'] });
    expect(errorJsonOf(error).error.hint).toBe('Try this. Or that.');
  });
});
