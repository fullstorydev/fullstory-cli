/** Exit codes are part of the public contract: scripts and agents branch on them. */
export enum ExitCode {
  Success = 0,
  Unexpected = 1,
  Usage = 2,
  Auth = 3,
  InvalidSpec = 4,
  Retryable = 5,
}

/** Stable names for `--json` error output, keyed by exit code. */
export const errorCodeNames: Record<Exclude<ExitCode, ExitCode.Success>, string> = {
  [ExitCode.Unexpected]: 'unexpected',
  [ExitCode.Usage]: 'usage',
  [ExitCode.Auth]: 'auth',
  [ExitCode.InvalidSpec]: 'invalid_spec',
  [ExitCode.Retryable]: 'retryable',
};

export function errorCodeName(exitCode: number): string {
  return (
    errorCodeNames[exitCode as Exclude<ExitCode, ExitCode.Success>] ??
    errorCodeNames[ExitCode.Unexpected]
  );
}
