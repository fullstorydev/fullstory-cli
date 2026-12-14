import { describe, expect, it } from 'vitest';
import { ExitCode } from '../src/exit-codes.ts';

describe('ExitCode', () => {
  it('matches the documented contract', () => {
    expect([
      ExitCode.Success,
      ExitCode.Unexpected,
      ExitCode.Usage,
      ExitCode.Auth,
      ExitCode.InvalidSpec,
      ExitCode.Retryable,
    ]).toEqual([0, 1, 2, 3, 4, 5]);
  });
});
