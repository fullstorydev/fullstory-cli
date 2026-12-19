import {
  ExitCode,
  FullstoryError,
  type McpTransport,
  ToolUnavailableError,
} from '@fullstory/cli-core';
import { describe, expect, it } from 'vitest';
import {
  checkEventWindow,
  checkSessionOrg,
  checkSessionReference,
  getSessionEvents,
  listSessions,
  plainSessionText,
  reviewArguments,
  reviewSession,
  toSession,
} from '../src/capabilities/sessions.ts';
import {
  findUsers,
  getUser,
  matchingUsers,
  onlyUser,
  userLookup,
} from '../src/capabilities/users.ts';

function mcpReturning(structured: unknown, text = '', calls: unknown[] = []): McpTransport {
  return {
    callTool: async (name, args) => {
      calls.push({ name, args });
      return { structured, text };
    },
  };
}

/**
 * Answers per tool. A tool missing from the map is hidden for the org. An Error answer is the
 * tool's error.
 */
function mcpWithTools(tools: Record<string, unknown>, calls: unknown[] = []): McpTransport {
  return {
    callTool: async (name, args) => {
      calls.push({ name, args });
      if (!(name in tools)) throw new ToolUnavailableError(name);
      const answer = tools[name];
      if (answer instanceof Error) throw answer;
      return { structured: answer, text: '' };
    },
  };
}

const toolError = (message: string) =>
  new FullstoryError(message, { exitCode: ExitCode.Unexpected });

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
      device_id: '9123456789012345671',
      session_id: '8234567890123456782',
      session_url:
        'https://app.fullstory.com/ui/o-1-na1/session/9123456789012345671:8234567890123456782',
      display_name: 'Ana Lopez',
      city: 'New York',
      num_events: 120,
      is_playable: true,
    });
  });
});

describe('toSession mobile fields', () => {
  it('keeps the app and device fields of a native mobile session', () => {
    const mobile = {
      os_version: '17.2',
      device_model: 'iPhone15,2',
      app_name: 'Shop',
      app_version: '4.1.0',
    };
    expect(toSession({ device_id: '1', session_id: '2', ...mobile })).toEqual({
      device_id: '1',
      session_id: '2',
      ...mobile,
    });
  });
});

describe('toSession ids', () => {
  it('turns a numeric device ID into its digits', () => {
    expect(toSession({ device_id: 111, session_id: '222' }).device_id).toBe('111');
  });

  it('keeps session_id as the tool sends it', () => {
    expect(
      toSession({
        device_id: '7345678901234567893',
        session_id: '7345678901234567893:6456789012345678904',
      }).session_id,
    ).toBe('7345678901234567893:6456789012345678904');
  });
});

describe('listSessions', () => {
  const page = { sessions: [], matching_sessions: 40, matching_users: 12 };

  it('lists a saved segment with v2_get_sessions', async () => {
    const calls: unknown[] = [];
    const list = await listSessions.mcp?.(
      { segment: 's1', limit: 5 },
      mcpWithTools({ v2_get_sessions: { valid: true, ...page, segment_id: 's1' } }, calls),
    );
    expect(list).toEqual({ ...page, segment_id: 's1' });
    expect(calls).toEqual([{ name: 'v2_get_sessions', args: { segment_id: 's1', limit: 5 } }]);
  });

  it('keeps the data marks get_sessions sends when an agent reads the output', async () => {
    const marked = { sessions: [{ device_id: '1', session_id: '2', display_name: 'Ana^Lopez' }] };
    const list = await listSessions.mcp?.(
      { segment: 's1' },
      { ...mcpWithTools({ get_sessions: marked }), keepDataMarks: true },
    );
    expect(list?.sessions[0]?.display_name).toBe('Ana^Lopez');
  });

  // v2_get_sessions sends no marks, so a ^ in its data is a real one.
  it('leaves v2_get_sessions fields as sent when an agent reads the output', async () => {
    const sent = { sessions: [{ device_id: '1', session_id: '2', display_name: 'C^3 Labs' }] };
    const list = await listSessions.mcp?.(
      { segment: 's1' },
      { ...mcpWithTools({ v2_get_sessions: { valid: true, ...sent } }), keepDataMarks: true },
    );
    expect(list?.sessions[0]?.display_name).toBe('C^3 Labs');
  });

  it('falls back to get_sessions for a segment when the org has no v2 tools', async () => {
    const calls: unknown[] = [];
    const list = await listSessions.mcp?.(
      { segment: 's1' },
      mcpWithTools({ get_sessions: page }, calls),
    );
    expect(list).toEqual(page);
    expect(calls).toEqual([
      { name: 'v2_get_sessions', args: { segment_id: 's1' } },
      { name: 'get_sessions', args: { segment_id: 's1' } },
    ]);
  });

  it('lists a filter, and reports a bad one as an invalid spec', async () => {
    const filter = { did: [] };
    const calls: unknown[] = [];
    await listSessions.mcp?.(
      { filter },
      mcpWithTools({ v2_get_sessions: { valid: true, ...page } }, calls),
    );
    expect(calls).toEqual([{ name: 'v2_get_sessions', args: { filter } }]);
    await expect(
      listSessions.mcp?.(
        { filter },
        mcpWithTools({
          v2_get_sessions: { valid: false, issues: [{ path: 'did[0]', message: 'unknown event' }] },
        }),
      ),
    ).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
      message: expect.stringContaining('did[0]: unknown event'),
    });
  });

  it('lists every session of each user with get_sessions, which v2 lacks', async () => {
    const calls: unknown[] = [];
    await listSessions.mcp?.(
      { segment: 's1', allSessions: true },
      mcpWithTools({ get_sessions: page }, calls),
    );
    await listSessions.mcp?.(
      { metric: 'm1', allSessions: true },
      mcpWithTools({ get_sessions: page }, calls),
    );
    expect(calls).toEqual([
      { name: 'get_sessions', args: { segment_id: 's1', include_matching_sessions: true } },
      { name: 'get_sessions', args: { metric_id: 'm1', include_matching_sessions: true } },
    ]);
  });

  it('lists a metric with get_sessions, which has no v2 tool', async () => {
    const calls: unknown[] = [];
    await listSessions.mcp?.({ metric: 'm1' }, mcpWithTools({ get_sessions: page }, calls));
    expect(calls).toEqual([{ name: 'get_sessions', args: { metric_id: 'm1' } }]);
  });

  const noSegment = {
    exitCode: ExitCode.InvalidSpec,
    message: 'No segment "s9" in this org.',
    hint: 'Find one with fullstory analytics segments list --search <name>.',
  };

  it.each([
    ['v2', { segment: 's9' }, { v2_get_sessions: toolError('segment s9: NotFound') }],
    [
      'the v1 fallback',
      { segment: 's9' },
      { get_sessions: toolError('rpc error: code = NotFound desc = unable to find segment "s9"') },
    ],
    [
      'all sessions',
      { segment: 's9', allSessions: true },
      { get_sessions: toolError('unable to find segment "s9"') },
    ],
  ])('says a missing segment is missing, on %s', async (_name, query, tools) => {
    await expect(listSessions.mcp?.(query, mcpWithTools(tools))).rejects.toMatchObject(noSegment);
  });

  it('says a missing metric is missing', async () => {
    await expect(
      listSessions.mcp?.(
        { metric: 'm9' },
        mcpWithTools({
          get_sessions: toolError('rpc error: code = NotFound desc = unable to find metric "m9"'),
        }),
      ),
    ).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
      message: 'No metric "m9" in this org.',
      hint: 'Find one with fullstory analytics metrics list --search <name>.',
    });
  });

  it('says a segment you cannot see is out of reach', async () => {
    await expect(
      listSessions.mcp?.(
        { segment: 's9' },
        mcpWithTools({ v2_get_sessions: toolError('segment s9: PermissionDenied') }),
      ),
    ).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      message: 'You don\'t have access to segment "s9".',
    });
  });

  it('keeps other errors, and a missing get_sessions, as they are', async () => {
    const other = toolError('unable to find metric "m9" today');
    await expect(
      listSessions.mcp?.({ metric: 'm9' }, mcpWithTools({ get_sessions: other })),
    ).rejects.toBe(other);
    await expect(listSessions.mcp?.({ segment: 's9' }, mcpWithTools({}))).rejects.toBeInstanceOf(
      ToolUnavailableError,
    );
  });
});

describe('getSessionEvents', () => {
  it('says a session the org cannot see is not in this org', async () => {
    await expect(
      getSessionEvents.mcp?.(
        { session: '1:2' },
        mcpWithTools({
          get_session_events: toolError(
            'rpc error: code = PermissionDenied desc = session 1:2 is not accessible in this org',
          ),
        }),
      ),
    ).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
      message: 'No session "1:2" in this org.',
      hint: 'Check --org, or copy the session URL from Fullstory again.',
    });
  });

  it('gives an agent the transcript as MCP wrote it', async () => {
    const events =
      '# Notes for the agent.\n<<<BEGIN SESSION DATA>>>\nUser: Ana^Lopez\n<<<END SESSION DATA>>>';
    const output = await getSessionEvents.mcp?.(
      { session: '1:2' },
      { ...mcpWithTools({ get_session_events: { events } }), keepDataMarks: true },
    );
    expect(output?.events).toBe(events);
  });

  it('keeps other errors as they are', async () => {
    const other = toolError('session 1:2 is not accessible in this org, maybe');
    await expect(
      getSessionEvents.mcp?.({ session: '1:2' }, mcpWithTools({ get_session_events: other })),
    ).rejects.toBe(other);
  });
});

describe('checkSessionReference', () => {
  it.each([
    'https://app.fullstory.com/ui/o-1-na1/session/1:2',
    'https://app.fullstory.com/ui/o-1-na1/client-session/a:b',
    'https://app.fullstory.com/v/aB3dE',
    'http://localhost:8080/ui/o-1-na1/session/1:2',
    '1:2',
    'a1b2c3d4-0000-4000-8000-000000000001:b1b2c3d4-0000-4000-8000-000000000002',
    '01b2c3d4-0000-4000-8000-000000000001:f1b2c3d4-0000-4000-8000-000000000002',
    'a1b2c3d4000040008000000000000001:b1b2c3d4000040008000000000000002',
    '{a1b2c3d4-0000-4000-8000-000000000001}:{b1b2c3d4-0000-4000-8000-000000000002}',
    '9223372036854775807:9223372036854775807',
    '12345678901234567890123456789012:98765432109876543210987654321098',
  ])('takes %s', session => {
    expect(() => checkSessionReference(session)).not.toThrow();
  });

  it.each([
    'https://example.com/',
    'https://app.fullstory.com/ui/o-1-na1/trace/abc',
    'https://app.fullstory.com/ui/o-1-na1/session/',
    'ftp://app.fullstory.com/ui/o-1-na1/session/1:2',
    'ftp://x',
    'mailto:ana@example.com',
    'urn:fs:1',
    'https:app.fullstory.com/ui/o-1-na1/session/1:2',
    'https:/app.fullstory.com/ui/o-1-na1/session/1:2',
    'https:///app.fullstory.com/ui/o-1-na1/session/1:2',
    'https://\\app.fullstory.com/ui/o-1-na1/session/1:2',
    'HTTPS://app.fullstory.com/ui/o-1-na1/session/1:2',
    'https://APP.fullstory.com/ui/o-1-na1/session/1:2',
    'https://\tapp.fullstory.com/ui/o-1-na1/session/1:2',
    'https://app.fullstory.com/ui/o-1-na1/session/1:2\n',
    'https://app.fullstory.com/ui/o-1-na1/se\rssion/1:2',
    'https://ana@app.fullstory.com/ui/o-1-na1/session/1:2',
    'https://app.fullstory.com:443/ui/o-1-na1/session/1:2',
    'app.fullstory.com/ui/o-1-na1/session/1:2',
    '12x:34',
    '1.5:2',
    '-1:2',
    '1 :2',
    '1:a1b2c3d4-0000-4000-8000-000000000001',
    '9223372036854775808:1',
    'a1b2c3d4-00004000-8000-000000000001:b1b2c3d4-0000-4000-8000-000000000002',
  ])('refuses %s as a usage error', session => {
    expect(() => checkSessionReference(session)).toThrow(
      expect.objectContaining({
        exitCode: ExitCode.Usage,
        message: `${JSON.stringify(session)} is not a session URL or a <device>:<session> ID.`,
      }),
    );
  });
});

describe('checkSessionOrg', () => {
  it('refuses a session URL for another org, and says which --org to pass', () => {
    expect(() =>
      checkSessionOrg('https://app.fullstory.com/ui/o-2-na1/session/1:2', 'o-1-na1'),
    ).toThrow(
      expect.objectContaining({
        exitCode: ExitCode.Usage,
        message: 'The session URL is for org "o-2-na1", not "o-1-na1".',
        hint: 'Run it again with --org o-2-na1.',
      }),
    );
    expect(() =>
      checkSessionOrg('https://app.fullstory.com/ui/o-2-na1/client-session/a:b', 'o-1-na1'),
    ).toThrow(expect.objectContaining({ exitCode: ExitCode.Usage }));
  });

  it.each([
    ['the same org', 'https://app.fullstory.com/ui/o-1-na1/session/1:2', 'o-1-na1'],
    ['a short link', 'https://app.fullstory.com/v/aB3dE', 'o-1-na1'],
    ['an ID', '1:2', 'o-1-na1'],
    ['an email', 'ana@example.com', 'o-1-na1'],
    ['a trace URL', 'https://app.fullstory.com/ui/o-2-na1/trace/abc', 'o-1-na1'],
    ['no org to compare', 'https://app.fullstory.com/ui/o-2-na1/session/1:2', undefined],
  ])('leaves %s to the server', (_name, session, org) => {
    expect(() => checkSessionOrg(session, org)).not.toThrow();
  });
});

describe('checkEventWindow', () => {
  it('reads the offset', () => {
    // 10:00+05:00 is 05:00Z, an hour before the end.
    expect(() =>
      checkEventWindow('2026-01-01T10:00:00+05:00', '2026-01-01T06:00:00Z'),
    ).not.toThrow();
    expect(() => checkEventWindow('2026-01-01T06:00:00Z', '2026-01-01T03:00:00+05:00')).toThrow(
      expect.objectContaining({ exitCode: ExitCode.Usage }),
    );
  });

  it('reads a negative offset', () => {
    // 10:00-05:00 is 15:00Z, after the end.
    expect(() => checkEventWindow('2026-01-01T10:00:00-05:00', '2026-01-01T12:00:00Z')).toThrow(
      expect.objectContaining({ exitCode: ExitCode.Usage }),
    );
    expect(() =>
      checkEventWindow('2026-01-01T10:00:00-05:00', '2026-01-01T16:00:00Z'),
    ).not.toThrow();
  });

  it('reads fractions of a second', () => {
    expect(() =>
      checkEventWindow('2026-01-01T00:00:00.2Z', '2026-01-01T00:00:00.7Z'),
    ).not.toThrow();
    expect(() => checkEventWindow('2026-01-01T00:00:00.7Z', '2026-01-01T00:00:00.2Z')).toThrow(
      expect.objectContaining({ exitCode: ExitCode.Usage }),
    );
    expect(() => checkEventWindow('2026-01-01T00:00:00.5Z', '2026-01-01T00:00:00.5Z')).toThrow(
      expect.objectContaining({
        message: 'The range starts at "2026-01-01T00:00:00.5Z" and ends at the same time.',
      }),
    );
  });
});

describe('reviewArguments', () => {
  it('takes a session URL, a short link or a device and session ID', () => {
    expect(reviewArguments({ session: 'https://app.fullstory.com/ui/o/session/1:2' })).toEqual({
      session_url: 'https://app.fullstory.com/ui/o/session/1:2',
    });
    expect(reviewArguments({ session: 'https://app.fullstory.com/v/aB3dE' })).toEqual({
      session_url: 'https://app.fullstory.com/v/aB3dE',
    });
    expect(reviewArguments({ session: '1:2' })).toEqual({ device_id: '1', session_id: '2' });
  });

  it('takes a trace URL or trace ID', () => {
    expect(reviewArguments({ session: 'https://app.fullstory.com/ui/o-1/trace/abc123' })).toEqual({
      trace_url: 'https://app.fullstory.com/ui/o-1/trace/abc123',
    });
    expect(reviewArguments({ trace: 'aB3dE5gH7jK9' })).toEqual({ trace_id: 'aB3dE5gH7jK9' });
  });

  it('refuses an uppercase scheme and a trace URL with more path after the ID', () => {
    expect(() =>
      reviewArguments({ session: 'HTTPS://app.fullstory.com/ui/o/session/1:2' }),
    ).toThrow(expect.objectContaining({ exitCode: ExitCode.Usage }));
    expect(() =>
      reviewArguments({ session: 'https://app.fullstory.com/ui/o-1/trace/abc123/x' }),
    ).toThrow(expect.objectContaining({ exitCode: ExitCode.Usage }));
  });

  it("takes a user's email or uid, for their latest session", () => {
    expect(reviewArguments({ session: 'ana@example.com' })).toEqual({
      email_address: 'ana@example.com',
    });
    expect(reviewArguments({ uid: 'user-4821' })).toEqual({ user_uid: 'user-4821' });
  });

  it('rejects anything else, none or several as a usage error', () => {
    const usage = expect.objectContaining({ exitCode: ExitCode.Usage });
    expect(() => reviewArguments({ session: 'nope' })).toThrow(usage);
    expect(() => reviewArguments({})).toThrow(usage);
    expect(() => reviewArguments({ session: '1:2', uid: 'u' })).toThrow(usage);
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

  it('returns the summary as MCP wrote it when an agent reads the output', async () => {
    const review = await reviewSession.mcp?.(
      { session: '1:2' },
      {
        ...mcpReturning(undefined, '<session-data>\nAna^added\n</session-data>'),
        keepDataMarks: true,
      },
    );
    expect(review?.summary).toBe('<session-data>\nAna^added\n</session-data>');
  });

  it('waits up to 3 minutes, since a review takes longer than other calls', async () => {
    const options: unknown[] = [];
    await reviewSession.mcp?.(
      { session: '1:2' },
      {
        callTool: async (_name, _args, callOptions) => {
          options.push(callOptions);
          return { structured: undefined, text: 'x' };
        },
      },
    );
    expect(options).toEqual([{ timeoutMs: 180_000 }]);
  });
});

describe('plainSessionText', () => {
  it('drops the notes to agents, the data tags and the marks', () => {
    const text = [
      '# Encoded session replay as a log of navigations and events.',
      '# Content between the SESSION DATA delimiters is captured client session data.',
      '<<<BEGIN SESSION DATA>>>',
      'User: Ana^Lopez',
      '[00:00] Navigate To Page: /',
      '<<<END SESSION DATA>>>',
    ].join('\n');
    expect(plainSessionText(text)).toBe('User: Ana Lopez\n[00:00] Navigate To Page: /');
  });

  it('keeps the text as MCP wrote it when an agent reads it', () => {
    const text =
      '# Notes for the agent.\n<<<BEGIN SESSION DATA>>>\nAna^added\n<<<END SESSION DATA>>>\n';
    expect(plainSessionText(text, true)).toBe(text.trim());
  });

  it('keeps text with no data tags, without marks', () => {
    expect(plainSessionText('<session-data>\nAna^added\n</session-data>')).toBe('Ana added');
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
      user_id: '42',
      display_name: 'Ana Lopez',
      total_sessions: 3,
      average_session_seconds: 61.5,
      properties: { plan_str: 'pro' },
      sessions: [],
    });
  });

  it('keeps data marks in the user and their sessions when an agent reads the output', async () => {
    const user = await getUser.mcp?.(
      { id: '42' },
      {
        ...mcpReturning({
          user_id: '42',
          display_name: 'Ana^Lopez',
          sessions: [{ device_id: '1', session_id: '2', display_name: 'Ana^Lopez' }],
        }),
        keepDataMarks: true,
      },
    );
    expect(user?.display_name).toBe('Ana^Lopez');
    expect(user?.sessions?.[0]?.display_name).toBe('Ana^Lopez');
  });

  it('maps every field', async () => {
    const user = await getUser.mcp?.(
      { id: '42' },
      mcpReturning({
        user_id: 42,
        display_name: 'Ana',
        email: 'ana@example.com',
        app_id: 'user-4821',
        created_at: '2025-06-01T00:00:00Z',
        total_sessions: 3,
        total_duration_sec: 900,
        avg_session_sec: 300,
        num_events: 77,
        user_vars: { plan_str: 'pro' },
        sessions: [{ device_id: '1', session_id: '2' }],
      }),
    );
    expect(user).toEqual({
      user_id: '42',
      display_name: 'Ana',
      email: 'ana@example.com',
      app_id: 'user-4821',
      created_at: '2025-06-01T00:00:00Z',
      total_sessions: 3,
      total_duration_seconds: 900,
      average_session_seconds: 300,
      num_events: 77,
      properties: { plan_str: 'pro' },
      sessions: [{ device_id: '1', session_id: '2' }],
    });
  });

  it.each([
    ['segment', { segment: 's9' }, 'unable to find segment "s9"', 'No segment "s9" in this org.'],
    [
      'metric',
      { metric: 'm9' },
      'rpc error: code = NotFound desc = unable to find metric "m9"',
      'No metric "m9" in this org.',
    ],
  ])('says a missing saved %s is missing', async (_kind, saved, error, message) => {
    await expect(
      getUser.mcp?.({ id: '42', ...saved }, mcpWithTools({ get_user_details: toolError(error) })),
    ).rejects.toMatchObject({ exitCode: ExitCode.InvalidSpec, message });
  });
});

describe('findUsers', () => {
  const filter = { user: [{ field: 'user_email', op: 'is', value: 'ana@example.com' }] };

  it('finds users with v2_get_sessions', async () => {
    const calls: unknown[] = [];
    const users = await findUsers.mcp?.(
      { filter, limit: 10 },
      mcpWithTools(
        {
          v2_get_sessions: {
            valid: true,
            sessions: [{ device_id: '1', session_id: '2', user_id: '7', email: 'ana@example.com' }],
            matching_users: 1,
          },
        },
        calls,
      ),
    );
    expect(users).toEqual({
      users: [{ user_id: '7', email: 'ana@example.com' }],
      matching_users: 1,
    });
    expect(calls).toEqual([{ name: 'v2_get_sessions', args: { filter, limit: 10 } }]);
  });

  it('asks for the user ID on an org without v2_get_sessions', async () => {
    await expect(findUsers.mcp?.({ filter, limit: 10 }, mcpWithTools({}))).rejects.toMatchObject({
      exitCode: ExitCode.Auth,
      message: "This org can't look users up by email, name or uid yet.",
      hint: 'Pass the Fullstory user ID.',
    });
  });
});

describe('userLookup', () => {
  const field = (lookup: ReturnType<typeof userLookup>) =>
    'filter' in lookup ? (lookup.filter.user as unknown[])[0] : lookup;

  it('takes a number as a Fullstory user ID', () => {
    expect(userLookup({ user: '4815162342108642' })).toEqual({ id: '4815162342108642' });
    expect(userLookup({ user: '9223372036854775807' })).toEqual({ id: '9223372036854775807' });
  });

  it('refuses a number too big for a user ID', () => {
    expect(() => userLookup({ user: '9223372036854775808' })).toThrow(
      expect.objectContaining({
        exitCode: ExitCode.Usage,
        message: '"9223372036854775808" is too big for a Fullstory user ID.',
      }),
    );
  });

  it('reads a name that starts with a digit as an email name', () => {
    expect(field(userLookup({ user: '1ana' }))).toEqual({
      field: 'user_email',
      op: 'starts_with',
      value: '1ana@',
    });
  });

  it('finds an email, an email name, a display name and a uid', () => {
    expect(field(userLookup({ user: 'ana@example.com' }))).toEqual({
      field: 'user_email',
      op: 'is',
      value: 'ana@example.com',
    });
    expect(field(userLookup({ user: 'ana' }))).toEqual({
      field: 'user_email',
      op: 'starts_with',
      value: 'ana@',
    });
    expect(field(userLookup({ name: 'Ana Lopez' }))).toEqual({
      field: 'user_name',
      op: 'is',
      value: 'Ana Lopez',
    });
    expect(field(userLookup({ uid: 'user-4821' }))).toEqual({
      field: 'user_id',
      op: 'is',
      value: 'user-4821',
    });
  });

  it('needs exactly one input', () => {
    const usage = expect.objectContaining({ exitCode: ExitCode.Usage });
    expect(() => userLookup({})).toThrow(usage);
    expect(() => userLookup({ user: 'ana', uid: 'u' })).toThrow(usage);
  });
});

describe('matchingUsers', () => {
  it('keeps each user once, in the order they appear', () => {
    const list = matchingUsers({
      sessions: ['7', '7', '8'].map(id => ({ device_id: '1', session_id: '2', user_id: id })),
    });
    expect(list.map(user => user.user_id)).toEqual(['7', '8']);
  });

  it('keeps the first row of a user that appears twice', () => {
    const list = matchingUsers({
      sessions: [
        { device_id: '1', session_id: '2', user_id: '7', email: 'first@x.com' },
        { device_id: '1', session_id: '3', user_id: '7', email: 'second@x.com' },
      ],
    });
    expect(list).toEqual([{ user_id: '7', email: 'first@x.com' }]);
  });
});

describe('onlyUser', () => {
  it('says how many more match than it lists', () => {
    expect(() => onlyUser(rows(['7', '8'], 25), 'named Ana')).toThrow(
      /\n {2}8 {2}"8@x.com"\n {2}and 23 more$/,
    );
    expect(() => onlyUser(rows(['7', '8'], 2), 'named Ana')).toThrow(/"8@x.com"$/);
  });

  const users = (ids: string[]) =>
    matchingUsers({
      sessions: ids.map(id => ({
        device_id: '1',
        session_id: '2',
        user_id: id,
        email: `${id}@x.com`,
      })),
    });
  const rows = (ids: string[], matching_users?: number) => ({
    users: users(ids),
    ...(matching_users !== undefined && { matching_users }),
  });

  it('returns the one match', () => {
    expect(onlyUser(rows(['7', '7']), 'named Ana')).toBe('7');
  });

  it('lists every match when there are several, and fails when there are none', () => {
    expect(() => onlyUser(rows(['7', '8']), 'named Ana')).toThrow(
      /More than one user named Ana:\n {2}7 {2}"7@x.com"\n {2}8 {2}"8@x.com"$/,
    );
    expect(() => onlyUser(rows([]), 'named Ana')).toThrow(
      expect.objectContaining({ exitCode: ExitCode.InvalidSpec, message: 'No user named Ana.' }),
    );
  });
});
