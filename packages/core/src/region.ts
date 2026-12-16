import type { Credential } from './credential.ts';
import { EnvVar } from './env.ts';

export type Region = 'na1' | 'eu1';

export type RegionResolution =
  | { status: 'resolved'; region: Region }
  | { status: 'mismatch'; credentialRegion: Region; orgRegion: Region };

const apiUrls: Record<Region, string> = {
  na1: 'https://api.fullstory.com',
  eu1: 'https://api.eu1.fullstory.com',
};

/** True for Fullstory's own API URLs. Any other URL came from FULLSTORY_API_URL. */
export function isFullstoryApiUrl(url: string): boolean {
  return Object.values(apiUrls).includes(url);
}

/**
 * The region a new login must be in: --region, else na1. With only FULLSTORY_API_URL set, nothing
 * says the region, so the login's orgs decide (undefined).
 */
export function expectedLoginRegion(
  requested: Region | undefined,
  apiUrlOverride: string | undefined,
): Region | undefined {
  if (requested) return requested;
  return apiUrlOverride ? undefined : 'na1';
}

/** EU org IDs end in `-eu1`. Everything else is NA. */
export function regionFromOrgId(orgId: string): Region {
  return orgId.endsWith('-eu1') ? 'eu1' : 'na1';
}

/** API keys start with their region: `na1.` or `eu1.`. Returns undefined for any other shape. */
export function regionFromApiKey(apiKey: string): Region | undefined {
  if (apiKey.startsWith('eu1.')) return 'eu1';
  if (apiKey.startsWith('na1.')) return 'na1';
  return undefined;
}

/** The region an API key or a login belongs to, when it says. */
function regionFromCredential(credential: Credential): Region | undefined {
  if (credential.kind === 'login') return credential.region;
  return regionFromApiKey(credential.apiKey);
}

/**
 * An API key or a login only works in its own region, so that region wins. An org from another
 * region would fail with a confusing auth error, so that is reported instead.
 */
export function resolveRegion(credential: Credential, org: string | undefined): RegionResolution {
  const credentialRegion = regionFromCredential(credential);
  const orgRegion = org ? regionFromOrgId(org) : undefined;
  if (credentialRegion && orgRegion && credentialRegion !== orgRegion) {
    return { status: 'mismatch', credentialRegion, orgRegion };
  }
  return { status: 'resolved', region: credentialRegion ?? orgRegion ?? 'na1' };
}

/** What commands say when the credentials and the org belong to different regions. */
export function regionMismatchProblem(
  credential: Credential,
  org: string | undefined,
  mismatch: { credentialRegion: Region; orgRegion: Region },
): { message: string; hint: string } {
  const holder = credential.kind === 'login' ? 'Your login' : 'The API key';
  return {
    message: `${holder} is for ${mismatch.credentialRegion}, but org ${org} is in ${mismatch.orgRegion}.`,
    hint: `Use an org in ${mismatch.credentialRegion}, or credentials from ${mismatch.orgRegion}.`,
  };
}

const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);

/** What commands say about a FULLSTORY_API_URL that `isSafeApiUrl` refuses. */
export const unsafeApiUrl = {
  message: `${EnvVar.ApiUrl} must be an https URL.`,
  hint: 'Use https://, or http:// only for localhost.',
} as const;

/** True for https URLs, and for http URLs to localhost, 127.0.0.1 or [::1]. */
export function isSafeApiUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && localHosts.has(url.hostname);
}

/** The API base URL. `overrideUrl` comes from FULLSTORY_API_URL and wins over the region. */
export function apiUrlFor(region: Region, overrideUrl?: string): string {
  if (overrideUrl) return overrideUrl.replace(/\/+$/, '');
  return apiUrls[region];
}
