import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { textOf } from '../http.ts';
import type { Region } from '../region.ts';
import { takeoverGuardPath } from './lock.ts';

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

const loginFileName = 'credentials.json';
const lockFileName = 'credentials.lock';

export class LoginStoreError extends Error {
  override name = 'LoginStoreError';
  /** What the person must do before a new login can be saved, like moving a folder away. */
  readonly fixFirst: string | undefined;

  constructor(message: string, options?: { fixFirst?: string }) {
    super(message);
    this.fixFirst = options?.fixFirst;
  }
}

/** What to do about a login file that can't be used. */
export function loginStoreHint(error: LoginStoreError, bin: string): string {
  return error.fixFirst ? `${error.fixFirst}, then run ${bin} login.` : `Run ${bin} login.`;
}

/** The CLI can't replace a folder at its login or lock file, so the person must move it first. */
function folderInTheWay(path: string, kind: 'login' | 'lock'): LoginStoreError {
  return new LoginStoreError(`${path} is a folder, not a ${kind} file.`, {
    fixFirst: 'Move or remove it',
  });
}

/**
 * Fails when anything but a plain file is where the lock that guards `credentials.json`, or its
 * takeover guard, goes. A folder or a link there would look like a lock held forever.
 */
export async function checkLockPath(configDir: string): Promise<void> {
  const lockPath = loginLockPath(configDir);
  for (const path of [lockPath, takeoverGuardPath(lockPath)]) {
    const found = await lstat(path).catch(() => undefined);
    if (!found || found.isFile()) continue;
    if (found.isDirectory()) throw folderInTheWay(path, 'lock');
    throw new LoginStoreError(`${path} is not a lock file.`, { fixFirst: 'Move or remove it' });
  }
}

export function loginPath(configDir: string): string {
  return join(configDir, loginFileName);
}

export function loginLockPath(configDir: string): string {
  return join(configDir, lockFileName);
}

/**
 * Reads `credentials.json`, or undefined when there is none. Text is trimmed and a blank email is
 * none; the client ID and tokens are kept as saved. Throws `LoginStoreError` if it can't be used,
 * or if its lock can't be taken, which every refresh, login and logout needs.
 */
export async function loadLogin(configDir: string): Promise<SavedLogin | undefined> {
  // First, so commands and every screen report it now, not at the next refresh.
  await checkLockPath(configDir);
  const path = loginPath(configDir);
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    // Node's message repeats the path, so only its code is added.
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EISDIR') throw folderInTheWay(path, 'login');
    throw new LoginStoreError(
      code ? `Can't read ${path} (${code}).` : `Can't read ${path}: ${(error as Error).message}`,
    );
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
  // Text is trimmed and orgs listed once, as token claims are read. isSavedLogin refused blanks,
  // except the email, where blank means none. The client ID and tokens are kept as saved.
  const orgs = [...new Set(parsed.orgs.map(org => org.trim()))] as SavedLogin['orgs'];
  return {
    ...parsed,
    apiUrl: parsed.apiUrl.trim(),
    authServer: parsed.authServer.trim(),
    email: textOf(parsed.email),
    orgs,
  };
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

/**
 * Writes and removes a throwaway file where `saveLogin` writes, to show that it can. Throws
 * `LoginStoreError` when a folder is where the login or its lock goes, since neither can be saved.
 */
export async function probeLoginDir(configDir: string): Promise<void> {
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  const path = loginPath(configDir);
  // Not a link's target: saveLogin replaces a link itself.
  const existing = await lstat(path).catch(() => undefined);
  if (existing?.isDirectory()) throw folderInTheWay(path, 'login');
  await checkLockPath(configDir);
  const probePath = `${path}.${randomUUID()}.tmp`;
  await writeFile(probePath, '', { mode: 0o600, flag: 'wx' });
  // The write worked, which is all this shows. A leftover empty file holds no secret.
  await rm(probePath, { force: true }).catch(() => {});
}

export async function deleteLogin(configDir: string): Promise<void> {
  await rm(loginPath(configDir), { force: true });
}

/** Checks values, not just types: a hand-edited file must not reach code that trusts it. */
function isSavedLogin(value: unknown): value is SavedLogin {
  if (typeof value !== 'object' || value === null) return false;
  const login = value as Partial<SavedLogin>;
  return (
    login.version === 1 &&
    isFilled(login.apiUrl) &&
    (login.region === 'na1' || login.region === 'eu1') &&
    isFilled(login.authServer) &&
    isFilled(login.clientId) &&
    isFilled(login.accessToken) &&
    Number.isFinite(login.accessTokenExpiresAt) &&
    (login.refreshToken === undefined || isFilled(login.refreshToken)) &&
    (login.email === undefined || typeof login.email === 'string') &&
    Array.isArray(login.orgs) &&
    login.orgs.length > 0 &&
    // Token claims leave out blank org names, so a blank one was edited in.
    login.orgs.every(org => typeof org === 'string' && org.trim() !== '') &&
    typeof login.signedInAt === 'number' &&
    !Number.isNaN(new Date(login.signedInAt).getTime())
  );
}

function isFilled(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}
