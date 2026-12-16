import { textOf } from '../http.ts';

/** What the CLI reads from an access token without a network call. */
export interface AccessTokenClaims {
  /** Every org the person allowed on the consent page. */
  orgs: string[];
  /** The signed-in person, when the token names one. */
  email: string | undefined;
  /** Milliseconds since the epoch. */
  expiresAt: number | undefined;
}

interface TokenPayload {
  sub?: unknown;
  exp?: unknown;
  org_id?: unknown;
  orgs?: unknown;
}

/**
 * Access tokens look like `<realm>.oauth!<JWT>`. The CLI only reads the JWT payload to list the
 * orgs, the email and the expiry. It never checks the signature: the server does that on every call.
 */
export function parseAccessToken(token: string): AccessTokenClaims | undefined {
  const jwt = token.slice(token.indexOf('!') + 1);
  const payloadPart = jwt.split('.')[1];
  if (!payloadPart) return undefined;

  let payload: TokenPayload;
  try {
    payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')) as TokenPayload;
  } catch {
    return undefined;
  }
  if (typeof payload !== 'object' || payload === null) return undefined;

  return {
    orgs: orgsOf(payload),
    email: emailOf(payload.sub),
    expiresAt: expiryOf(payload.exp),
  };
}

/** The subject when it is an email. Other subjects are user IDs. */
function emailOf(subject: unknown): string | undefined {
  const text = textOf(subject);
  return text?.includes('@') ? text : undefined;
}

/** Milliseconds, or undefined for a value no date can hold. */
function expiryOf(exp: unknown): number | undefined {
  if (typeof exp !== 'number') return undefined;
  const expiresAt = exp * 1000;
  return Number.isFinite(expiresAt) ? expiresAt : undefined;
}

// A multi-org token lists its orgs in `orgs`. Older tokens carry a single `org_id`.
function orgsOf(payload: TokenPayload): string[] {
  if (typeof payload.orgs === 'object' && payload.orgs !== null && !Array.isArray(payload.orgs)) {
    // Trimming can make two names the same, so each is listed once.
    const names = Object.keys(payload.orgs)
      .map(org => org.trim())
      .filter(org => org !== '');
    return [...new Set(names)];
  }
  const orgId = textOf(payload.org_id);
  if (orgId) return [orgId];
  return [];
}
