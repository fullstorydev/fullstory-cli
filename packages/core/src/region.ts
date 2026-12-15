import type { Credential } from './credential.ts';

export type Region = 'na1' | 'eu1';

export type RegionResolution =
  | { status: 'resolved'; region: Region }
  | { status: 'mismatch'; keyRegion: Region; orgRegion: Region };

const apiUrls: Record<Region, string> = {
  na1: 'https://api.fullstory.com',
  eu1: 'https://api.eu1.fullstory.com',
};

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

/**
 * An API key only works in its own region, so it wins. A key and an org from different regions
 * would fail with a confusing auth error, so that is reported instead.
 */
export function resolveRegion(credential: Credential, org: string | undefined): RegionResolution {
  const keyRegion = credential.kind === 'apiKey' ? regionFromApiKey(credential.apiKey) : undefined;
  const orgRegion = org ? regionFromOrgId(org) : undefined;
  if (keyRegion && orgRegion && keyRegion !== orgRegion) {
    return { status: 'mismatch', keyRegion, orgRegion };
  }
  return { status: 'resolved', region: keyRegion ?? orgRegion ?? 'na1' };
}

const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);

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
