/**
 * Exit codes are part of the public contract: scripts and agents branch on them.
 * Each code tells the caller who acts next.
 */
export enum ExitCode {
  Success = 0,
  /** Something failed that the caller can't fix. */
  Unexpected = 1,
  /** Fix the command: a flag, an argument, an env var or the config file. */
  Usage = 2,
  /** A person must act, for example sign in or approve access. */
  Auth = 3,
  /** The spec sent to Fullstory was rejected. Fix it and retry. */
  InvalidSpec = 4,
  /** Fullstory is busy or unreachable. Retry later. */
  Retryable = 5,
  /** Work started and is still running. The error's hint names the command that resumes it. */
  Pending = 6,
  /** Stopped with Ctrl-C. */
  Interrupted = 130,
}

/** Stable names for the error JSON `code`, keyed by exit code. */
export const errorCodeNames: Record<Exclude<ExitCode, ExitCode.Success>, string> = {
  [ExitCode.Unexpected]: 'unexpected',
  [ExitCode.Usage]: 'usage',
  [ExitCode.Auth]: 'auth',
  [ExitCode.InvalidSpec]: 'invalid_spec',
  [ExitCode.Retryable]: 'retryable',
  [ExitCode.Pending]: 'pending',
  [ExitCode.Interrupted]: 'interrupted',
};

export function errorCodeName(exitCode: number): string {
  return (
    errorCodeNames[exitCode as Exclude<ExitCode, ExitCode.Success>] ??
    errorCodeNames[ExitCode.Unexpected]
  );
}
