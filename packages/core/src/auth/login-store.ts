import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Region } from '../region.ts';

/** A saved browser login. Lives in its own file so `config.json` never holds a secret. */
export interface SavedLogin {
  version: 1;
  /** The API the login belongs to. Tokens only work there. */
  apiUrl: string;
  region: Region;
  authServer: string;
  clientId: string;
  accessToken: string;
  /** Milliseconds since the epoch. */
  accessTokenExpiresAt: number;
  refreshToken: string | undefined;
  email: string | undefined;
  orgs: [string, ...string[]];
  /** Milliseconds since the epoch. */
  signedInAt: number;
}

export const loginFileName = 'credentials.json';

export class LoginStoreError extends Error {
  override name = 'LoginStoreError';
}

export function loginPath(configDir: string): string {
  return join(configDir, loginFileName);
}

export async function loadLogin(configDir: string): Promise<SavedLogin | undefined> {
  const path = loginPath(configDir);
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new LoginStoreError(`Can't read ${path}: ${(error as Error).message}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new LoginStoreError(`${path} is not valid JSON.`);
  }
  if (!isSavedLogin(parsed)) {
    throw new LoginStoreError(`${path} is not a login this CLI understands.`);
  }
  return parsed;
}

/** Writes atomically, readable only by the current user. */
export async function saveLogin(configDir: string, login: SavedLogin): Promise<void> {
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  const path = loginPath(configDir);
  // A name nobody can guess, created fresh: a planted file or link can't take the tokens.
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, `${JSON.stringify(login, null, 2)}\n`, {
      mode: 0o600,
      flag: 'wx',
    });
    await chmod(temporaryPath, 0o600);
    await rename(temporaryPath, path);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
}

export async function deleteLogin(configDir: string): Promise<void> {
  await rm(loginPath(configDir), { force: true });
}

function isSavedLogin(value: unknown): value is SavedLogin {
  if (typeof value !== 'object' || value === null) return false;
  const login = value as Partial<SavedLogin>;
  return (
    login.version === 1 &&
    typeof login.apiUrl === 'string' &&
    (login.region === 'na1' || login.region === 'eu1') &&
    typeof login.authServer === 'string' &&
    typeof login.clientId === 'string' &&
    typeof login.accessToken === 'string' &&
    typeof login.accessTokenExpiresAt === 'number' &&
    (login.refreshToken === undefined || typeof login.refreshToken === 'string') &&
    (login.email === undefined || typeof login.email === 'string') &&
    Array.isArray(login.orgs) &&
    login.orgs.length > 0 &&
    login.orgs.every(org => typeof org === 'string') &&
    typeof login.signedInAt === 'number'
  );
}
