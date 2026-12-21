/** Environment variables the CLI reads. */
export const EnvVar = {
  ApiKey: 'FULLSTORY_API_KEY',
  Org: 'FULLSTORY_ORG',
  /** Overrides the API base URL. Must be https, except http to localhost. */
  ApiUrl: 'FULLSTORY_API_URL',
  /** `json` or `text`. Wins over pipe and agent detection. */
  Output: 'FULLSTORY_OUTPUT',
  /** `1`, `true` or `yes` forces agent mode; `0`, `false` or `no` turns agent detection off. Other values are ignored. */
  Agent: 'FULLSTORY_AGENT',
  /** Forces a backend: `mcp`, `rest`, or `<capability>=mcp|rest`, comma-separated; a per-capability choice wins. Repo checkouts only. */
  Backend: 'FULLSTORY_BACKEND',
  /** `1`, `true` or `yes` also runs read-only capabilities on the other backend after a successful run, and reports a match, the first difference, or a failure. Repo checkouts only. */
  BackendCompare: 'FULLSTORY_BACKEND_COMPARE',
  /** Any value except `0`, `false`, `no` or blank turns the update check off. */
  NoUpdateCheck: 'FULLSTORY_NO_UPDATE_CHECK',
  /** Any value except `0`, `false`, `no` or blank hides the welcome banner. */
  NoBanner: 'FULLSTORY_NO_BANNER',
} as const;
