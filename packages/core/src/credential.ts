import type { Region } from './region.ts';

/** How a command authenticates. A login always carries at least one org. */
export type Credential =
  | { kind: 'apiKey'; apiKey: string }
  | {
      kind: 'login';
      orgs: readonly [string, ...string[]];
      /** A login belongs to one region and one API. Its tokens only work there. */
      region: Region;
      apiUrl: string;
      email: string | undefined;
    };
