import { describe, expect, it } from 'vitest';
import { ExitCode, errorCodeName } from '../src/exit-codes.ts';

describe('ExitCode', () => {
  it('matches the documented contract', () => {
    expect([
      ExitCode.Success,
      ExitCode.Unexpected,
      ExitCode.Usage,
      ExitCode.Auth,
      ExitCode.InvalidSpec,
      ExitCode.Retryable,
      ExitCode.Pending,
      ExitCode.Interrupted,
    ]).toEqual([0, 1, 2, 3, 4, 5, 6, 130]);
  });
});

describe('errorCodeName', () => {
  it.each([
    [1, 'unexpected'],
    [2, 'usage'],
    [3, 'auth'],
    [4, 'invalid_spec'],
    [5, 'retryable'],
    [6, 'pending'],
    [130, 'interrupted'],
  ])('names exit code %i %s', (exitCode, name) => {
    expect(errorCodeName(exitCode)).toBe(name);
  });

  it('falls back to unexpected for an unknown code', () => {
    expect(errorCodeName(42)).toBe('unexpected');
  });
});
