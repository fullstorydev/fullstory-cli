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
  withToolFallback,
} from '@fullstory/cli-core';
import { type Session, type SessionList, toSession, v2Sessions } from './sessions.ts';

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

/** One user and their recent sessions. A saved ID the org doesn't have exits 4 with a hint. */
export const getUser = defineCapability<GetUser, User>({
  id: 'users.get',
  serves: 'mcp',
  readOnly: true,
  mcp: async (input, mcp) => {
    const details = () =>
      mcp.callTool('get_user_details', {
        user_id: input.id,
        ...(input.segment && { segment_id: input.segment }),
        ...(input.metric && { metric_id: input.metric }),
        ...(input.limit !== undefined && { limit: input.limit }),
      });
    const { structured } = await (input.segment
      ? findSaved('segment', input.segment, details)
      : input.metric
        ? findSaved('metric', input.metric, details)
        : details());
    const user = removeDataMarks(asObject(structured));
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
      sessions: asArray(user.sessions).map(toSession),
    }) as User;
  },
});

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
  if (/^\d+$/.test(user)) return { id: user };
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

export interface FindUsers {
  filter: Record<string, unknown>;
  limit: number;
}

/**
 * The users a lookup filter matches, from `v2_get_sessions`. It has no v1 fallback, so an org
 * without it can only pass a Fullstory user ID.
 */
export const findUsers = defineCapability<FindUsers, UserMatch[]>({
  id: 'users.find',
  serves: 'mcp',
  readOnly: true,
  mcp: async (input, mcp) =>
    matchingUsers(
      await withToolFallback(
        () => v2Sessions(mcp, { filter: input.filter, limit: input.limit }),
        () => {
          throw new FullstoryError("This org can't look users up by email, name or uid yet.", {
            exitCode: ExitCode.Auth,
            hint: 'Pass the Fullstory user ID.',
          });
        },
      ),
    ),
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
export function onlyUser(users: UserMatch[], label: string): string {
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
  throw new FullstoryError(`More than one user ${label}:\n  ${lines.join('\n  ')}`, {
    exitCode: ExitCode.Usage,
    hint: 'Pass the user ID of the one you want.',
  });
}
