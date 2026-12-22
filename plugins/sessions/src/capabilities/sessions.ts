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
  invalidSpec,
  type McpTransport,
  quoted,
  removeDataMarks,
  toolErrorText,
  withToolFallback,
} from '@fullstory/cli-core';

// The output types below are the `--json` contract: the v2 MCP tool output, that shape mapped
// from a v1 tool, or, where there is no v2 tool, the shape a v3 route would have. See the
// analytics plugin's metrics.ts.

/** One session, as `v2_get_sessions` and `get_sessions` both send it. */
export interface Session {
  /** 64-bit, so a string. */
  device_id: string;
  /** Opaque. Pass it as it is to other commands. */
  session_id: string;
  session_url?: string;
  user_id?: string;
  display_name?: string;
  email?: string;
  last_event_at?: string;
  duration_seconds?: number;
  num_events?: number;
  /** Matching sessions this user has. Without --all-sessions, each row is one user. */
  num_sessions?: number;
  last_page_url?: string;
  is_playable?: boolean;
  city?: string;
  device?: string;
  os?: string;
  /** Native mobile sessions only, as of the last matching event. */
  os_version?: string;
  device_model?: string;
  app_name?: string;
  app_version?: string;
}

export interface SessionList {
  sessions: Session[];
  /** Totals for the whole segment, filter or metric, not for this page. */
  matching_sessions?: number;
  matching_users?: number;
  /** The segment ID you gave. */
  segment_id?: string;
}

/** `keepMarks`: an agent reads the output, so the MCP data marks stay. */
export function toSession(entry: unknown, keepMarks = false): Session {
  const fields = asObject(entry);
  const session = keepMarks ? fields : removeDataMarks(fields);
  return compact({
    device_id: idString(session.device_id) ?? '',
    session_id: idString(session.session_id) ?? '',
    session_url: asString(session.session_url),
    user_id: idString(session.user_id),
    display_name: asString(session.display_name),
    email: asString(session.email),
    last_event_at: asString(session.last_event_at),
    duration_seconds: asNumber(session.duration_seconds),
    num_events: asNumber(session.num_events),
    num_sessions: asNumber(session.num_sessions),
    last_page_url: asString(session.last_page_url),
    is_playable: typeof session.is_playable === 'boolean' ? session.is_playable : undefined,
    city: asString(session.city),
    device: asString(session.device),
    os: asString(session.os),
    os_version: asString(session.os_version),
    device_model: asString(session.device_model),
    app_name: asString(session.app_name),
    app_version: asString(session.app_version),
  }) as Session;
}

function idString(value: unknown): string | undefined {
  return value === undefined || value === null || value === '' ? undefined : String(value);
}

export interface ListSessions {
  segment?: string | undefined;
  metric?: string | undefined;
  /** A segment filter written inline: did, user and constraints. */
  filter?: Record<string, unknown> | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
  /** Every matching session of each user on the page, not one each. Only get_sessions has it. */
  allSessions?: boolean | undefined;
}

/**
 * Sessions that match a saved segment, a segment filter or a saved metric. `v2_get_sessions`
 * takes a segment or a filter. A metric, a segment with --all-sessions, and a segment on an org
 * that can't use the v2 tools use `get_sessions`, which sends the same rows. A saved ID the org
 * doesn't have exits 4 with a hint.
 */
export const listSessions = defineCapability<ListSessions, SessionList>({
  id: 'sessions.list',
  serves: 'mcp',
  readOnly: true,
  mcp: async (query, mcp) => {
    const paging = {
      ...(query.limit !== undefined && { limit: query.limit }),
      ...(query.offset !== undefined && { offset: query.offset }),
    };
    const expand = query.allSessions ? { include_matching_sessions: true } : {};
    const v1 = async (source: Record<string, string>) =>
      toSessionList(
        (await mcp.callTool('get_sessions', { ...source, ...paging, ...expand })).structured,
        mcp.keepDataMarks,
      );
    const v2 = (source: Record<string, unknown>) => v2Sessions(mcp, { ...source, ...paging });

    const { metric, segment } = query;
    if (metric) return findSaved('metric', metric, () => v1({ metric_id: metric }));
    if (segment) {
      return findSaved('segment', segment, () =>
        // The command refuses --all-sessions with a filter, so a segment is here.
        query.allSessions
          ? v1({ segment_id: segment })
          : withToolFallback(
              () => v2({ segment_id: segment }),
              () => v1({ segment_id: segment }),
            ),
      );
    }
    const filter = query.filter ?? {};
    return withToolFallback(
      () => v2({ filter }),
      () => {
        throw new FullstoryError("This org can't list sessions for a filter yet.", {
          exitCode: ExitCode.Auth,
          hint: 'Use --segment with a saved segment ID.',
        });
      },
    );
  },
});

/** One `v2_get_sessions` call. A filter the tool refuses exits 4 with its problems. */
export async function v2Sessions(
  mcp: McpTransport,
  args: Record<string, unknown>,
): Promise<SessionList> {
  const { structured } = await mcp.callTool('v2_get_sessions', args);
  const output = asObject(structured);
  if (output.valid === false) throw invalidSpec('segment', output.issues);
  return toSessionList(output, mcp.keepDataMarks);
}

function toSessionList(structured: unknown, keepMarks = false): SessionList {
  const output = asObject(structured);
  return compact({
    sessions: asArray(output.sessions).map(entry => toSession(entry, keepMarks)),
    matching_sessions: asNumber(output.matching_sessions),
    matching_users: asNumber(output.matching_users),
    segment_id: asString(output.segment_id) || undefined,
  }) as SessionList;
}

export interface SessionEvents {
  session: string;
  /** What happened in the session, in order, as Fullstory writes it for reading. */
  events: string;
}

export interface GetSessionEvents {
  session: string;
  from?: string | undefined;
  to?: string | undefined;
}

/** The events of one session, as a readable transcript. */
export const getSessionEvents = defineCapability<GetSessionEvents, SessionEvents>({
  id: 'sessions.events',
  serves: 'mcp',
  readOnly: true,
  mcp: async (input, mcp) => {
    const { structured, text } = await mcp
      .callTool('get_session_events', {
        session_id: input.session,
        ...(input.from && { start_time: input.from, end_time: input.to }),
      })
      .catch(error => {
        throw sessionLookupError(input.session, error);
      });
    // An empty transcript is still the answer; the reply text is only for tools with no
    // structured output.
    const output = asObject(structured).events;
    const events = typeof output === 'string' ? output : text;
    return { session: input.session, events: plainSessionText(events, mcp.keepDataMarks) };
  },
});

export interface SessionReview {
  session: string;
  /** The session in brief: user, device, and key events in order. */
  summary: string;
}

/**
 * Reviews a session: one call to the review summary tool.
 */
export const reviewSession = defineCapability<ReviewTarget, SessionReview>({
  id: 'sessions.review',
  serves: 'mcp',
  readOnly: false,
  mcp: async (target, mcp) => {
    const { text } = await mcp.callTool('review-summary', reviewArguments(target), {
      timeoutMs: 180_000,
    });
    const session = target.session ?? target.trace ?? target.uid ?? '';
    return { session, summary: plainSessionText(text, mcp.keepDataMarks) };
  },
});

// The events tool says `session <device>:<session> is not accessible in this org` for a session
// the org doesn't have or can't see, maybe after a gRPC prefix.
function sessionLookupError(session: string, error: unknown): unknown {
  if (!(error instanceof FullstoryError)) return error;
  if (!/^session \d+:\d+ is not accessible in this org$/.test(toolErrorText(error))) return error;
  return new FullstoryError(`No session ${quoted(session)} in this org.`, {
    exitCode: ExitCode.InvalidSpec,
    hint: 'Check --org, or copy the session URL from Fullstory again.',
  });
}

const sessionDataStart = '<<<BEGIN SESSION DATA>>>';
const sessionDataTags = /<<<(BEGIN|END) SESSION DATA>>>\n?|<\/?session-data>\n?/g;

/**
 * MCP writes session text for agents: notes to the agent before the data, tags around it, and
 * marks in it. Output for scripts is the data alone. `keepMarks`: an agent reads the output, so
 * the text stays as MCP wrote it.
 */
export function plainSessionText(text: string, keepMarks = false): string {
  if (keepMarks) return text.trim();
  const start = text.indexOf(sessionDataStart);
  const data = start === -1 ? text : text.slice(start);
  return removeDataMarks(data.replace(sessionDataTags, '')).trim();
}

/** What to review: exactly one of these. An email or uid means that user's latest session. */
export interface ReviewTarget {
  /** A session or trace URL, a short link, a <device>:<session> ID, or an email. */
  session?: string | undefined;
  /** A trace ID. */
  trace?: string | undefined;
  /** The user ID your app sends to Fullstory when it identifies the user. */
  uid?: string | undefined;
}

/** Maps a review target to the review tool's arguments. */
export function reviewArguments(target: ReviewTarget): Record<string, string> {
  const given = [target.session, target.trace, target.uid].filter(Boolean);
  if (given.length !== 1) {
    throw new FullstoryError('Pass one session, --trace or --uid.', {
      exitCode: ExitCode.Usage,
      hint: sessionHint,
    });
  }
  if (target.trace) return { trace_id: target.trace };
  if (target.uid) return { user_uid: target.uid };
  return sessionArguments(target.session ?? '');
}

function sessionArguments(session: string): Record<string, string> {
  if (!looksLikeUrl(session) && session.includes('@')) return { email_address: session };
  const found = sessionReference(session);
  if (found) return found;
  throw notASession(session, 'a session URL, a <device>:<session> ID or an email');
}

/** Checks a session URL or <device>:<session> ID, as `sessions events` takes it. */
export function checkSessionReference(session: string): void {
  const found = sessionReference(session);
  if (!found || 'trace_url' in found) {
    throw notASession(session, 'a session URL or a <device>:<session> ID');
  }
}

/**
 * The review tool's arguments for a session or trace URL, or a <device>:<session> ID. A URL must
 * be http(s), with a path the tools take: a session, client session, short link or trace.
 */
function sessionReference(session: string): Record<string, string> | undefined {
  if (looksLikeUrl(session)) {
    // Only the form Fullstory gives you: the URL exactly as the parser writes it back, http(s),
    // no user name. The parser fixes up case, slashes, backslashes, tabs and line breaks, but
    // the tools get the text as typed and can't read those.
    const url = URL.parse(session);
    if (!url || url.href !== session || !/^https?:$/.test(url.protocol)) return undefined;
    if (url.username || url.password) return undefined;
    if (/\/trace\/[^/]+\/?$/.test(url.pathname)) return { trace_url: session };
    return sessionPath.test(url.pathname) ? { session_url: session } : undefined;
  }
  if (!isIdPair(session)) return undefined;
  const [device = '', sessionId = ''] = session.split(':');
  return { device_id: device, session_id: sessionId };
}

const sessionPath = /\/(session|client-session|v)\/[^/]/;

// <device>:<session> as the tools take it: two signed 64-bit numbers, or two UUIDs a client
// makes, with all four hyphens, none, or in braces.
const hex = (count: number) => `[\\da-f]{${count}}`;
const dashed = [8, 4, 4, 4, 12].map(hex).join('-');
const uuid = `(?:${dashed}|\\{${dashed}\\}|${hex(32)})`;
const uuidPair = new RegExp(`^${uuid}:${uuid}$`, 'i');
const numberPair = /^\d+:\d+$/;
const idPair = new RegExp(`${uuidPair.source}|${numberPair.source}`, 'i');
const maxId = 2n ** 63n - 1n;

// 32 digits is a UUID without hyphens, so a pair of them is a UUID pair, not two numbers.
function isIdPair(text: string): boolean {
  if (uuidPair.test(text)) return true;
  return numberPair.test(text) && text.split(':').every(part => BigInt(part) <= maxId);
}

// Any scheme, with or without //, so ftp://... or mailto:... is refused as a URL and not read as
// <device>:<session> or an email. A UUID pair can start like a scheme, so it is checked first.
function looksLikeUrl(text: string): boolean {
  return !idPair.test(text) && /^[a-z][a-z\d+.-]*:/i.test(text);
}

/**
 * A session URL names its org (`/ui/<org>/session/...`). A URL for an org other than the one the
 * command runs in is a usage error, so it says which --org to pass. Short links name no org.
 */
export function checkSessionOrg(session: string | undefined, org: string | undefined): void {
  if (!session || !org) return;
  const found = sessionReference(session);
  if (!found?.session_url) return;
  const urlOrg = /^\/ui\/([^/]+)\//.exec(URL.parse(session)?.pathname ?? '')?.[1];
  if (!urlOrg || urlOrg === org) return;
  throw new FullstoryError(`The session URL is for org ${quoted(urlOrg)}, not ${quoted(org)}.`, {
    exitCode: ExitCode.Usage,
    hint: `Run it again with --org ${urlOrg}.`,
  });
}

function notASession(session: string, what: string): FullstoryError {
  return new FullstoryError(`${quoted(session)} is not ${what}.`, {
    exitCode: ExitCode.Usage,
    hint: sessionHint,
  });
}

const sessionHint = 'Copy the session URL from Fullstory, or an ID from fullstory sessions list.';

/**
 * Checks an event time window before any call. Each side is a date, a UTC time to the minute, or
 * an RFC 3339 timestamp, as the events tool takes them, and the window must end after it starts.
 */
export function checkEventWindow(from: string, to: string): void {
  const start = eventTime(from);
  const end = eventTime(to);
  if (start > end) {
    throw new FullstoryError(
      `The range starts at ${quoted(from)}, after it ends at ${quoted(to)}.`,
      { exitCode: ExitCode.Usage },
    );
  }
  if (start === end) {
    throw new FullstoryError(`The range starts at ${quoted(from)} and ends at the same time.`, {
      exitCode: ExitCode.Usage,
    });
  }
}

// 2026-01-31, 2026-01-31T14:30 (UTC), or 2026-01-31T14:30:00Z with optional fraction and offset.
const eventTimeFormat =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?(?:Z|([+-])(\d{2}):(\d{2})))?)?$/;

/** Milliseconds since the epoch. Rejects anything else, and days or times that don't exist. */
function eventTime(text: string): number {
  const match = eventTimeFormat.exec(text);
  const part = (index: number) => Number(match?.[index] ?? 0);
  const [year, month, day] = [part(1), part(2), part(3)];
  const [hour, minute, second] = [part(4), part(5), part(6)];
  const [offsetHours, offsetMinutes] = [part(9), part(10)];
  const time = Date.UTC(year, month - 1, day, hour, minute, second);
  const date = new Date(time);
  // Date.UTC rolls 2026-02-30 over to March, so a day that doesn't exist changes the month.
  const exists =
    match !== null &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    hour < 24 &&
    minute < 60 &&
    second < 60 &&
    offsetHours < 24 &&
    offsetMinutes < 60;
  if (!exists) {
    throw new FullstoryError(`${quoted(text)} is not a time like 2026-01-31T14:30:00Z.`, {
      exitCode: ExitCode.Usage,
      hint: 'Use RFC 3339, or YYYY-MM-DD or YYYY-MM-DDTHH:MM in UTC.',
    });
  }
  const fraction = Number(match[7] ?? 0) * 1000;
  const offset = (match[8] === '-' ? -1 : 1) * (offsetHours * 60 + offsetMinutes) * 60_000;
  return time + fraction - offset;
}
