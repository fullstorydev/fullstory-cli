import { ExitCode, type McpTransport, ToolUnavailableError } from '@fullstory/cli-core';
import { describe, expect, it } from 'vitest';
import {
  listSessions,
  plainSessionText,
  reviewArguments,
  reviewSession,
  toSession,
} from '../src/capabilities/sessions.ts';
import { getUser, matchingUsers, onlyUser, userLookup } from '../src/capabilities/users.ts';

function mcpReturning(structured: unknown, text = '', calls: unknown[] = []): McpTransport {
  return {
    callTool: async (name, args) => {
      calls.push({ name, args });
      return { structured, text };
    },
  };
}

/** Answers per tool. A tool missing from the map is hidden for the org, as a flag would hide it. */
function mcpWithTools(tools: Record<string, unknown>, calls: unknown[] = []): McpTransport {
  return {
    callTool: async (name, args) => {
      calls.push({ name, args });
      if (!(name in tools)) throw new ToolUnavailableError(name);
      return { structured: tools[name], text: '' };
    },
  };
}

describe('toSession', () => {
  it('removes data marks and keeps 64-bit IDs exact', () => {
    expect(
      toSession({
        device_id: '5446011893563443069',
        session_id: '6871530823349035826',
        session_url:
          'https://app.fullstory.com/ui/o-1-na1/session/5446011893563443069:6871530823349035826',
        display_name: 'Ana^Lopez',
        city: 'New^York',
        num_events: 120,
        is_playable: true,
      }),
    ).toEqual({
      device_id: '5446011893563443069',
      session_id: '6871530823349035826',
      session_url:
        'https://app.fullstory.com/ui/o-1-na1/session/5446011893563443069:6871530823349035826',
      display_name: 'Ana Lopez',
      city: 'New York',
      num_events: 120,
      is_playable: true,
    });
  });
});

describe('toSession ids', () => {
  it('keeps session_id as the tool sends it', () => {
    expect(
      toSession({
        device_id: '6465189752020509177',
        session_id: '6465189752020509177:7442097847086410574',
      }).session_id,
    ).toBe('6465189752020509177:7442097847086410574');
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
    await expect(
      listSessions.mcp?.({ filter: {}, allSessions: true }, mcpWithTools({})),
    ).rejects.toMatchObject({ exitCode: ExitCode.Usage });
  });

  it('lists a metric with get_sessions, which has no v2 tool', async () => {
    const calls: unknown[] = [];
    await listSessions.mcp?.({ metric: 'm1' }, mcpWithTools({ get_sessions: page }, calls));
    expect(calls).toEqual([{ name: 'get_sessions', args: { metric_id: 'm1' } }]);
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
});

describe('userLookup', () => {
  const field = (lookup: ReturnType<typeof userLookup>) =>
    'filter' in lookup ? (lookup.filter.user as unknown[])[0] : lookup;

  it('takes a number as a Fullstory user ID', () => {
    expect(userLookup({ user: '5074255921840128' })).toEqual({ id: '5074255921840128' });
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

describe('onlyUser', () => {
  const rows = (ids: string[]) =>
    matchingUsers({
      sessions: ids.map(id => ({
        device_id: '1',
        session_id: '2',
        user_id: id,
        email: `${id}@x.com`,
      })),
    });

  it('keeps each user once', () => {
    expect(rows(['7', '7', '8']).map(user => user.user_id)).toEqual(['7', '8']);
  });

  it('returns the one match', () => {
    expect(onlyUser(rows(['7', '7']), 'named Ana')).toBe('7');
  });

  it('lists every match when there are several, and fails when there are none', () => {
    expect(() => onlyUser(rows(['7', '8']), 'named Ana')).toThrow(
      /More than one user named Ana:\n {2}7 {2}<7@x.com>\n {2}8 {2}<8@x.com>/,
    );
    expect(() => onlyUser([], 'named Ana')).toThrow(
      expect.objectContaining({ exitCode: ExitCode.Usage, message: 'No user named Ana.' }),
    );
  });
});
