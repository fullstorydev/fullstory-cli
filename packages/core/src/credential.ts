/** How a command authenticates. A login always carries at least one org. */
export type Credential =
  | { kind: 'apiKey'; apiKey: string }
  | { kind: 'login'; accessToken: string; orgs: readonly [string, ...string[]] };
