/** Environment variables the CLI reads. */
export const EnvVar = {
  ApiKey: 'FULLSTORY_API_KEY',
  Org: 'FULLSTORY_ORG',
  /** Overrides the API base URL. */
  ApiUrl: 'FULLSTORY_API_URL',
  /** `json` or `text`. Wins over pipe and agent detection. */
  Output: 'FULLSTORY_OUTPUT',
  /** `1` forces agent mode, `0` turns agent detection off. */
  Agent: 'FULLSTORY_AGENT',
  /** Forces a backend: `mcp`, `rest`, or `<capability>=mcp|rest`. For trying REST early. */
  Backend: 'FULLSTORY_BACKEND',
  /** `1` also runs read-only commands on the other backend and reports differences. */
  BackendCompare: 'FULLSTORY_BACKEND_COMPARE',
  /** Any value turns the update check off. */
  NoUpdateCheck: 'FULLSTORY_NO_UPDATE_CHECK',
} as const;
