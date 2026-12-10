import {
  asArray,
  asNumber,
  asObject,
  asString,
  compact,
  defineCapability,
  ExitCode,
  FullstoryError,
  removeDataMarks,
} from '@fullstory/cli-core';

// The output types below are the `--json` contract.

export interface Session {
  /** `<device_id>:<session_id>`, the form other commands take. */
  id: string;
  url?: string;
  user_id?: string;
  display_name?: string;
  email?: string;
  last_event_at?: string;
  duration_seconds?: number;
  events?: number;
  /** Sessions this user has in the result, when the tool groups them by user. */
  user_sessions?: number;
  last_page_url?: string;
  playable?: boolean;
  city?: string;
  device?: string;
  os?: string;
}

export interface SessionList {
  sessions: Session[];
  matching_sessions?: number;
  matching_users?: number;
}

export function toSession(entry: unknown): Session {
  const session = removeDataMarks(asObject(entry));
  const device = session.device_id === undefined ? undefined : String(session.device_id);
  const sessionId = session.session_id === undefined ? undefined : String(session.session_id);
  return compact({
    id: sessionKey(device, sessionId),
    url: asString(session.session_url),
    user_id: session.user_id === undefined ? undefined : String(session.user_id),
    display_name: asString(session.display_name),
    email: asString(session.email),
    last_event_at: asString(session.last_event_at),
    duration_seconds: asNumber(session.duration_seconds),
    events: asNumber(session.num_events),
    user_sessions: asNumber(session.num_sessions),
    last_page_url: asString(session.last_page_url),
    playable: typeof session.is_playable === 'boolean' ? session.is_playable : undefined,
    city: asString(session.city),
    device: asString(session.device),
    os: asString(session.os),
  }) as Session;
}

// get_sessions sends session_id as `<device>:<session>` already. Older output sent them apart.
function sessionKey(device: string | undefined, sessionId: string | undefined): string {
  if (!sessionId) return '';
  if (sessionId.includes(':') || !device) return sessionId;
  return `${device}:${sessionId}`;
}

export interface ListSessions {
  segment?: string | undefined;
  metric?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

/** Sessions that match a saved segment or metric. */
export const listSessions = defineCapability<ListSessions, SessionList>({
  id: 'sessions.list',
  serves: 'mcp',
  readOnly: true,
  mcp: async (query, mcp) => {
    const { structured } = await mcp.callTool('get_sessions', {
      ...(query.segment && { segment_id: query.segment }),
      ...(query.metric && { metric_id: query.metric }),
      ...(query.limit !== undefined && { limit: query.limit }),
      ...(query.offset !== undefined && { offset: query.offset }),
      include_matching_sessions: true,
    });
    const output = asObject(structured);
    return compact({
      sessions: asArray(output.sessions).map(toSession),
      matching_sessions: asNumber(output.matching_sessions),
      matching_users: asNumber(output.matching_users),
    }) as SessionList;
  },
});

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
    const { structured, text } = await mcp.callTool('get_session_events', {
      session_id: input.session,
      ...(input.from && { start_time: input.from, end_time: input.to }),
    });
    const events = asString(asObject(structured).events) ?? text;
    return { session: input.session, events };
  },
});

export interface SessionReview {
  session: string;
  /** Fullstory's summary of what the person did and where they struggled. */
  summary: string;
}

/**
 * Reviews a session: one call to the review summary tool. It counts as a session review, at
 * the same price as from MCP.
 */
export const reviewSession = defineCapability<{ session: string }, SessionReview>({
  id: 'sessions.review',
  serves: 'mcp',
  readOnly: false,
  mcp: async ({ session }, mcp) => {
    const { text } = await mcp.callTool('review-summary', reviewTarget(session), {
      timeoutMs: 180_000,
    });
    return { session, summary: withoutSessionDataTags(removeDataMarks(text)) };
  },
});

/** MCP wraps session data in tags for agents. CLI output is plain data, like the marks. */
function withoutSessionDataTags(text: string): string {
  return text.replace(/<\/?session-data>\n?/g, '').trim();
}

/** The review tools take a session URL, or a device and session ID. */
export function reviewTarget(session: string): Record<string, string> {
  if (/^https?:\/\//.test(session)) return { session_url: session };
  const [device, sessionId, ...rest] = session.split(':');
  if (device && sessionId && rest.length === 0) return { device_id: device, session_id: sessionId };
  throw new FullstoryError(`"${session}" is not a session URL or <device>:<session> ID.`, {
    exitCode: ExitCode.Usage,
    hint: 'Copy the session URL from Fullstory, or an id from fullstory sessions list.',
  });
}
