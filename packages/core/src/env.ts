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
  /** Any value except `0`, `false`, `no` or blank turns the update check off. */
  NoUpdateCheck: 'FULLSTORY_NO_UPDATE_CHECK',
} as const;
