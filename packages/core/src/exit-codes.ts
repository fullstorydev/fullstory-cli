/** Exit codes are part of the public contract: scripts and agents branch on them. */
export enum ExitCode {
  Success = 0,
  Unexpected = 1,
  Usage = 2,
  Auth = 3,
  InvalidSpec = 4,
  Retryable = 5,
}
