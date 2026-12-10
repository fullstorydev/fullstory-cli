import {
  asArray,
  asNumber,
  asObject,
  asString,
  compact,
  defineCapability,
  removeDataMarks,
} from '@fullstory/cli-core';
import { type Session, toSession } from './sessions.ts';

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

/** One user and their recent sessions. */
export const getUser = defineCapability<GetUser, User>({
  id: 'users.get',
  serves: 'mcp',
  readOnly: true,
  mcp: async (input, mcp) => {
    const { structured } = await mcp.callTool('get_user_details', {
      user_id: input.id,
      ...(input.segment && { segment_id: input.segment }),
      ...(input.metric && { metric_id: input.metric }),
      ...(input.limit !== undefined && { limit: input.limit }),
    });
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

// The tool sends custom properties as a JSON string.
function parseProperties(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'object' && value !== null) return value as Record<string, unknown>;
  if (typeof value !== 'string' || !value) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}
