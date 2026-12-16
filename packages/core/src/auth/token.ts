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
    email: typeof payload.sub === 'string' && payload.sub.includes('@') ? payload.sub : undefined,
    expiresAt: expiryOf(payload.exp),
  };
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
    return Object.keys(payload.orgs).filter(org => org.trim() !== '');
  }
  if (typeof payload.org_id === 'string' && payload.org_id.trim()) return [payload.org_id];
  return [];
}
