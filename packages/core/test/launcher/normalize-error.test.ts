import { Errors } from '@oclif/core';
import { describe, expect, it } from 'vitest';
import { normalizeError, printable, validExitCode } from '../../src/launcher/normalize-error.ts';

describe('validExitCode', () => {
  it.each([
    [1, 1],
    [5, 5],
    [255, 255],
    [256, 1],
    [0, 1],
    [-1, 1],
    [1.5, 1],
    ['x', 1],
    [undefined, 1],
  ])('maps CLIError exit %j to %j', (exit, expected) => {
    const error = new Errors.CLIError('x');
    error.oclif.exit = exit as number;
    expect(validExitCode(error)).toBe(expected);
  });

  it('lets only an ExitError end with 0', () => {
    expect(validExitCode(new Errors.ExitError(0))).toBe(0);
    expect(validExitCode(new Errors.ExitError(256))).toBe(1);
  });
});

describe('printable', () => {
  it('keeps a valid suggestions list and a valid cause', () => {
    const error = new Errors.CLIError('x', { suggestions: ['Retry.'] });
    const cause = new Error('inner');
    error.cause = cause;
    printable(error);
    expect(error.suggestions).toEqual(['Retry.']);
    expect(error.cause).toBe(cause);
  });

  it('drops suggestions that are not a list', () => {
    const error = new Errors.CLIError('x');
    (error as { suggestions: unknown }).suggestions = 'Retry later.';
    printable(error);
    expect(error.suggestions).toBeUndefined();
  });

  it('keeps only the string lines of a mixed list', () => {
    const error = new Errors.CLIError('x');
    (error as { suggestions: unknown }).suggestions = ['a', 1, 'b'];
    printable(error);
    expect(error.suggestions).toEqual(['a', 'b']);
  });

  it('drops a primitive cause', () => {
    const error = new Errors.CLIError('x');
    error.cause = 'network down';
    printable(error);
    expect(error.cause).toBeUndefined();
  });

  it('breaks a cause that loops back', () => {
    const error = new Errors.CLIError('x');
    const other = new Error('other');
    error.cause = other;
    other.cause = error;
    printable(error);
    expect(other.cause).toBeUndefined();
  });

  it('leaves a frozen error alone without throwing', () => {
    const error = Object.freeze(new Error('x'));
    expect(printable(error)).toBe(error);
  });

  it('passes non-objects through', () => {
    expect(printable(undefined)).toBeUndefined();
    expect(printable('boom')).toBe('boom');
  });
});

describe('normalizeError', () => {
  it('turns an out-of-range exit code into 1', () => {
    const error = new Errors.CLIError('x', { exit: 256 });
    expect(normalizeError(error).oclif.exit).toBe(1);
  });

  it('reports `help bogus` as an unknown command with a hint', () => {
    const error = normalizeError(new Errors.CLIError('Command a:b not found.'));
    expect(error.message).toBe('"a b" is not a fullstory command.');
    expect(error.suggestions).toEqual(['Run fullstory --help to see the commands.']);
    expect(error.oclif.exit).toBe(2);
  });

  it('turns parse errors into usage errors', () => {
    const error = new Errors.CLIError('Nonexistent flag: --nope', { exit: 1 });
    (error as unknown as { parse: object }).parse = {};
    expect(normalizeError(error).oclif.exit).toBe(2);
  });

  it('stops help from being shown again after a parse error for help', () => {
    const error = new Errors.CLIError('x');
    Object.assign(error, { parse: { input: { context: { id: 'help' } } } });
    expect((normalizeError(error) as { showHelp?: boolean }).showHelp).toBe(false);
  });

  it('hides flag values echoed back in a parse error', () => {
    const error = new Errors.CLIError('Nonexistent flag: --apikey=na1.SECRET');
    (error as unknown as { parse: object }).parse = {};
    expect(normalizeError(error).message).toBe('Nonexistent flag: --apikey=…');
  });

  it('leaves a plain Error and odd values alone', () => {
    const plain = new Error('boom');
    expect(normalizeError(plain)).toBe(plain);
    expect(plain.message).toBe('boom');
    expect(normalizeError(undefined)).toBeUndefined();
    expect(normalizeError(null)).toBeNull();
  });
});
