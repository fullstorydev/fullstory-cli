import type { Region } from '@fullstory/cli-core';
import type { SetupHosts } from './hosts.ts';

export interface SetupOptions {
  /** Directory of the app being instrumented. */
  dir: string;
  /** No network calls: canned account and a placeholder snippet. */
  mock: boolean;
  /** Send anonymous install telemetry. */
  telemetry: boolean;
  /** Agent ID that skips the picker. */
  agent: string | undefined;
  /** Integration IDs that skip the picker. */
  integrations: string[] | undefined;
  /** Print each install prompt as it's built, then continue. */
  printPrompt: boolean;
  /** Accept every gate without asking. Required when nobody is at the terminal. */
  yes: boolean;
  /** Ask before opening browser tabs, and print links when the answer is no. */
  openInBrowser: boolean;
  debug: boolean;
  /** CLI version, shown in the intro. */
  version: string;
}

/** The org setup installs into, and how to call Fullstory for it. */
export interface SetupAccount {
  orgId: string;
  email: string | undefined;
  region: Region;
  hosts: SetupHosts;
  /** Headers for authenticated calls: the credential, the org and the user agent. */
  requestHeaders(): Promise<Record<string, string>>;
}

/** Thrown when the person cancels a prompt before anything was installed. */
export class CancelledError extends Error {
  constructor() {
    super('cancelled');
  }
}
