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
  /** Any value except `0`, `false`, `no` or blank turns the update check off. */
  NoUpdateCheck: 'FULLSTORY_NO_UPDATE_CHECK',
} as const;
