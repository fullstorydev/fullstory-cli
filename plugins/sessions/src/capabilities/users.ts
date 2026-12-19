import {
  asArray,
  asNumber,
  asObject,
  asString,
  compact,
  defineCapability,
  ExitCode,
  FullstoryError,
  findSaved,
  parseJson,
  quoted,
  removeDataMarks,
  toolErrorText,
  withToolFallback,
} from '@fullstory/cli-core';
import { type Session, type SessionList, toSession, v2Sessions } from './sessions.ts';

/**
 * The `--json` contract of `users get`. There is no v2 tool, so it is the shape a v3 route would
 * have: `get_user_details` output with v3 names (`total_duration_seconds`, `properties`).
 */
export interface User {
  user_id: string;
  display_name?: string;
  email?: string;
  app_id?: string;
  created_at?: string;
  total_sessions?: number;
  total_duration_seconds?: number;
  average_session_seconds?: number;
  num_events?: number;
  /** Custom user properties. */
  properties?: Record<string, unknown>;
  sessions: Session[];
}

export interface GetUser {
  id: string;
  segment?: string | undefined;
  metric?: string | undefined;
  limit?: number | undefined;
}

/**
 * One user and their recent sessions. A user, or a saved ID, the org doesn't have exits 4 with a
 * hint.
 */
export const getUser = defineCapability<GetUser, User>({
  id: 'users.get',
  serves: 'mcp',
  readOnly: true,
  mcp: async (input, mcp) => {
    const details = () =>
      mcp
        .callTool('get_user_details', {
          user_id: input.id,
          ...(input.segment && { segment_id: input.segment }),
          ...(input.metric && { metric_id: input.metric }),
          ...(input.limit !== undefined && { limit: input.limit }),
        })
        .catch(error => {
          throw userLookupError(input.id, error);
        });
    const { structured } = await (input.segment
      ? findSaved('segment', input.segment, details)
      : input.metric
        ? findSaved('metric', input.metric, details)
        : details());
    const fields = asObject(structured);
    const user = mcp.keepDataMarks ? fields : removeDataMarks(fields);
    return compact({
      user_id: user.user_id === undefined ? input.id : String(user.user_id),
      display_name: asString(user.display_name),
      email: asString(user.email),
      app_id: asString(user.app_id),
      created_at: asString(user.created_at),
      total_sessions: asNumber(user.total_sessions),
      total_duration_seconds: asNumber(user.total_duration_sec),
      average_session_seconds: asNumber(user.avg_session_sec),
      num_events: asNumber(user.num_events),
      properties: parseProperties(user.user_vars),
      sessions: asArray(user.sessions).map(entry => toSession(entry, mcp.keepDataMarks)),
    }) as User;
  },
});

const userHint = 'Check the ID, or look the user up by email, --name or --uid.';

// The tool says `failed to fetch user <id>` for a user the org doesn't have, maybe after a gRPC
// prefix. It says the same when its backend fails, so the message doesn't claim the user is gone.
function userLookupError(id: string, error: unknown): unknown {
  if (!(error instanceof FullstoryError)) return error;
  if (toolErrorText(error) !== `failed to fetch user ${id}`) return error;
  return new FullstoryError(`Fullstory couldn't find user ${quoted(id)}.`, {
    exitCode: ExitCode.InvalidSpec,
    hint: userHint,
  });
}

// Fullstory user IDs are signed 64-bit numbers.
const maxUserId = 2n ** 63n - 1n;

// The tool sends custom properties as a JSON string. 64-bit numbers in it stay exact.
function parseProperties(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'object' && value !== null) return value as Record<string, unknown>;
  if (typeof value !== 'string' || !value) return undefined;
  const parsed = parseJson(value);
  return typeof parsed === 'object' && parsed !== null
    ? (parsed as Record<string, unknown>)
    : undefined;
}

/** How to find a user: their Fullstory ID, or a filter that should match only them. */
export type UserLookup = { id: string } | { filter: Record<string, unknown>; label: string };

export interface UserQuery {
  /** A Fullstory user ID, an email, or the part of an email before the @. */
  user?: string | undefined;
  /** Display name, exact. */
  name?: string | undefined;
  /** The ID the app passed when it identified the user. */
  uid?: string | undefined;
}

/**
 * Fullstory user IDs are numbers. Anything with an @ is an email, anything else an email name.
 * Blank values count as missing.
 */
export function userLookup(query: UserQuery): UserLookup {
  const given = [query.user, query.name, query.uid].filter(Boolean).length;
  if (given !== 1) {
    throw new FullstoryError(
      given === 0
        ? 'Pass a user, --name or --uid.'
        : 'Pass a user, --name or --uid, not more than one.',
      { exitCode: ExitCode.Usage, hint: 'See the examples in fullstory users get --help.' },
    );
  }
  if (query.name) return byField('user_name', 'is', query.name, `named ${quoted(query.name)}`);
  if (query.uid) return byField('user_id', 'is', query.uid, `with uid ${quoted(query.uid)}`);
  const user = query.user ?? '';
  if (/^\d+$/.test(user)) {
    if (BigInt(user) > maxUserId) {
      throw new FullstoryError(`${quoted(user)} is too big for a Fullstory user ID.`, {
        exitCode: ExitCode.Usage,
        hint: userHint,
      });
    }
    return { id: user };
  }
  if (user.includes('@')) return byField('user_email', 'is', user, `with email ${quoted(user)}`);
  const prefix = `${user}@`;
  return byField('user_email', 'starts_with', prefix, `with an email starting ${quoted(prefix)}`);
}

function byField(field: string, op: string, value: string, label: string): UserLookup {
  return { filter: { user: [{ field, op, value }] }, label };
}

export interface UserMatch {
  user_id: string;
  display_name?: string;
  email?: string;
}

export interface UserMatches {
  /** Each user once, at most one page of them. */
  users: UserMatch[];
  /** How many users match in all. */
  matching_users?: number;
}

export interface FindUsers {
  filter: Record<string, unknown>;
  limit: number;
}

/**
 * The users a lookup filter matches, from `v2_get_sessions`. It has no v1 fallback, so an org
 * without it can only pass a Fullstory user ID.
 */
export const findUsers = defineCapability<FindUsers, UserMatches>({
  id: 'users.find',
  serves: 'mcp',
  readOnly: true,
  mcp: async (input, mcp) => {
    const list = await withToolFallback(
      () => v2Sessions(mcp, { filter: input.filter, limit: input.limit }),
      () => {
        throw new FullstoryError("This org can't look users up by email, name or uid yet.", {
          exitCode: ExitCode.Auth,
          hint: 'Pass the Fullstory user ID.',
        });
      },
    );
    return compact({
      users: matchingUsers(list),
      matching_users: list.matching_users,
    }) as UserMatches;
  },
});

/** The distinct users in a session list, in the order they appear. */
export function matchingUsers(list: SessionList): UserMatch[] {
  const users = new Map<string, UserMatch>();
  for (const session of list.sessions) {
    if (!session.user_id || users.has(session.user_id)) continue;
    users.set(
      session.user_id,
      compact({
        user_id: session.user_id,
        display_name: session.display_name,
        email: session.email,
      }) as UserMatch,
    );
  }
  return [...users.values()];
}

/** The one user a lookup found. No match, or more than one, is an error to fix the input. */
export function onlyUser(matches: UserMatches, label: string): string {
  const { users } = matches;
  const [first] = users;
  if (!first) {
    // As a saved metric or segment that isn't there.
    throw new FullstoryError(`No user ${label}.`, {
      exitCode: ExitCode.InvalidSpec,
      hint: 'Check the spelling, or look the user up by email, --name or --uid.',
    });
  }
  if (users.length === 1) return first.user_id;
  const lines = users.map(user =>
    [user.user_id, quoted(user.display_name), quoted(user.email)].filter(Boolean).join('  '),
  );
  const more = (matches.matching_users ?? 0) - users.length;
  if (more > 0) lines.push(`and ${more} more`);
  throw new FullstoryError(`More than one user ${label}:\n  ${lines.join('\n  ')}`, {
    exitCode: ExitCode.Usage,
    hint: 'Pass the user ID of the one you want.',
  });
}
