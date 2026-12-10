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
  withToolFallback,
} from '@fullstory/cli-core';

// The output types below are the `--json` contract: the v2 MCP tool output, or that shape mapped
// from a v1 tool. See the analytics plugin's metrics.ts.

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
  /** Matching sessions this user has. Each row is one user with one representative session. */
  num_sessions?: number;
  last_page_url?: string;
  is_playable?: boolean;
  city?: string;
  device?: string;
  os?: string;
}

export interface SessionList {
  sessions: Session[];
  /** Totals for the whole segment or metric, not for this page. */
  matching_sessions?: number;
  matching_users?: number;
  /** The segment ID you gave. */
  segment_id?: string;
}

export function toSession(entry: unknown): Session {
  const session = removeDataMarks(asObject(entry));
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
}

/**
 * Sessions that match a saved segment, a segment filter or a saved metric. `v2_get_sessions`
 * takes a segment or a filter. A metric, and a segment on an org without the v2 tools, use
 * `get_sessions`, which sends the same rows.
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
    const v1 = async (source: Record<string, string>) =>
      toSessionList((await mcp.callTool('get_sessions', { ...source, ...paging })).structured);
    const v2 = async (source: Record<string, unknown>) => {
      const { structured } = await mcp.callTool('v2_get_sessions', { ...source, ...paging });
      const output = asObject(structured);
      if (output.valid === false) throw invalidFilter(asArray(output.issues));
      return toSessionList(output);
    };

    if (query.metric) return v1({ metric_id: query.metric });
    if (query.segment) {
      const segment = query.segment;
      return withToolFallback(
        () => v2({ segment_id: segment }),
        () => v1({ segment_id: segment }),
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

function toSessionList(structured: unknown): SessionList {
  const output = asObject(structured);
  return compact({
    sessions: asArray(output.sessions).map(toSession),
    matching_sessions: asNumber(output.matching_sessions),
    matching_users: asNumber(output.matching_users),
    segment_id: asString(output.segment_id) || undefined,
  }) as SessionList;
}

/** Every problem in the filter, one per line, as the analytics commands report a bad spec. */
function invalidFilter(issues: unknown[]): FullstoryError {
  const lines = issues.map(entry => {
    const issue = asObject(entry);
    // The tool wraps the filter in a definition. The user's file is the filter itself.
    const path = asString(issue.path)?.replace(/^definition\.filter\.?/, '');
    return `  ${path ? `${path}: ` : ''}${asString(issue.message) ?? asString(issue.code) ?? 'invalid'}`;
  });
  return new FullstoryError(`Fullstory rejected the filter:\n${lines.join('\n')}`, {
    exitCode: ExitCode.InvalidSpec,
    hint: 'Fix every problem listed and run it again.',
  });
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
