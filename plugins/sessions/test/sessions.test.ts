import { ExitCode, type McpTransport } from '@fullstory/cli-core';
import { describe, expect, it } from 'vitest';
import {
  listSessions,
  reviewSession,
  reviewTarget,
  toSession,
} from '../src/capabilities/sessions.ts';
import { getUser } from '../src/capabilities/users.ts';

function mcpReturning(structured: unknown, text = '', calls: unknown[] = []): McpTransport {
  return {
    callTool: async (name, args) => {
      calls.push({ name, args });
      return { structured, text };
    },
  };
}

describe('toSession', () => {
  it('removes data marks and keeps 64-bit IDs exact', () => {
    expect(
      toSession({
        device_id: '9123456789012345671',
        session_id: '8234567890123456782',
        session_url:
          'https://app.fullstory.com/ui/o-1-na1/session/9123456789012345671:8234567890123456782',
        display_name: 'Ana^Lopez',
        city: 'New^York',
        num_events: 120,
        is_playable: true,
      }),
    ).toEqual({
      id: '9123456789012345671:8234567890123456782',
      url: 'https://app.fullstory.com/ui/o-1-na1/session/9123456789012345671:8234567890123456782',
      display_name: 'Ana Lopez',
      city: 'New York',
      events: 120,
      playable: true,
    });
  });
});

describe('toSession ids', () => {
  it('keeps a session_id that already names the device, as some tools send it', () => {
    expect(
      toSession({
        device_id: '7345678901234567893',
        session_id: '7345678901234567893:6456789012345678904',
      }).id,
    ).toBe('7345678901234567893:6456789012345678904');
  });
});

describe('listSessions', () => {
  it('asks get_sessions for the match counts too', async () => {
    const calls: unknown[] = [];
    const list = await listSessions.mcp?.(
      { segment: 's1', limit: 5 },
      mcpReturning({ sessions: [], matching_sessions: 40, matching_users: 12 }, '', calls),
    );
    expect(list).toEqual({ sessions: [], matching_sessions: 40, matching_users: 12 });
    expect(calls).toEqual([
      {
        name: 'get_sessions',
        args: { segment_id: 's1', limit: 5, include_matching_sessions: true },
      },
    ]);
  });
});

describe('reviewTarget', () => {
  it('takes a session URL or a device and session ID', () => {
    expect(reviewTarget('https://app.fullstory.com/ui/o/session/1:2')).toEqual({
      session_url: 'https://app.fullstory.com/ui/o/session/1:2',
    });
    expect(reviewTarget('1:2')).toEqual({ device_id: '1', session_id: '2' });
  });

  it('rejects anything else as a usage error', () => {
    expect(() => reviewTarget('nope')).toThrow(
      expect.objectContaining({ exitCode: ExitCode.Usage }),
    );
  });
});

describe('reviewSession', () => {
  it('returns the review summary text without data marks', async () => {
    const review = await reviewSession.mcp?.(
      { session: '1:2' },
      mcpReturning(undefined, 'Ana^added^to^cart'),
    );
    expect(review).toEqual({ session: '1:2', summary: 'Ana added to cart' });
  });
});

describe('getUser', () => {
  it('maps get_user_details and parses custom properties', async () => {
    const user = await getUser.mcp?.(
      { id: '42' },
      mcpReturning({
        user_id: '42',
        display_name: 'Ana^Lopez',
        total_sessions: 3,
        avg_session_sec: 61.5,
        user_vars: '{"plan_str":"pro"}',
        sessions: [],
      }),
    );
    expect(user).toEqual({
      id: '42',
      display_name: 'Ana Lopez',
      total_sessions: 3,
      average_session_seconds: 61.5,
      properties: { plan_str: 'pro' },
      sessions: [],
    });
  });
});
