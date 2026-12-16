import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let lines: string[];
let previousExitCode: typeof process.exitCode;
let previousOutput: string | undefined;

beforeEach(() => {
  lines = [];
  previousExitCode = process.exitCode;
  previousOutput = process.env.FULLSTORY_OUTPUT;
  process.exitCode = undefined;
  process.env.FULLSTORY_OUTPUT = 'json';
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  }) as typeof process.stderr.write);
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = previousExitCode;
  if (previousOutput === undefined) delete process.env.FULLSTORY_OUTPUT;
  else process.env.FULLSTORY_OUTPUT = previousOutput;
});

describe('commandNotFound in json mode', () => {
  it('goes through the shared writer, so an earlier crash line stays the only one', async () => {
    // The writer keeps its one-line state at module level, so load fresh copies.
    vi.resetModules();
    const { writeErrorJson, writeOneErrorPerProcess, errorLineWritten } = await import(
      '../src/base-command.ts'
    );
    const { commandNotFound } = await import('../src/hooks.ts');
    writeOneErrorPerProcess();
    writeErrorJson(new Error('early failure'), {
      error: { code: 'unexpected', message: 'early failure' },
    });
    const hook = { config: { bin: 'fullstory', findTopic: () => undefined } };
    await commandNotFound.call(hook as never, { id: 'bogus' } as never);
    expect(lines).toEqual(['{"error":{"code":"unexpected","message":"early failure"}}\n']);
    expect(errorLineWritten()).toBe(true);
    expect(process.exitCode).toBe(1);
  });
});
