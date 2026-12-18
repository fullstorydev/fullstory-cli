import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type FakeFullstory,
  FakeRawResponse,
  type McpRequest,
  startFakeFullstory,
} from '../../core/test/support/fake-fullstory.ts';
import { errorOf, runCli } from './support/run.ts';

let configDir: string;
let fake: FakeFullstory;
const toolCalls: Array<{ name: string; args: Record<string, unknown> }> = [];

/**
 * Per test answers by tool: structured output, `{ error }` for a tool error, `{ text }` for a tool
 * that only sends text, or `{ raw }` for structured output written on the wire as it is.
 */
let answers: Record<string, unknown> = {};

function tool(request: McpRequest): unknown {
  if (request.method !== 'tools/call') return {};
  const name = request.params?.name ?? '';
  toolCalls.push({ name, args: request.params?.arguments ?? {} });
  const answer = answers[name];
  if (answer === undefined) {
    return {
      content: [{ type: 'text', text: `Tool "${name}" is not available for org o-1-na1.` }],
      isError: true,
    };
  }
  if (typeof answer === 'object' && answer !== null) {
    if ('error' in answer) {
      return { content: [{ type: 'text', text: String(answer.error) }], isError: true };
    }
    if ('text' in answer) return { content: [{ type: 'text', text: String(answer.text) }] };
    if ('raw' in answer) {
      const raw = String(answer.raw);
      return new FakeRawResponse((response, id) => {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(
          `{"jsonrpc":"2.0","id":${id},"result":{"content":[{"type":"text","text":${JSON.stringify(raw)}}],"structuredContent":${raw}}}`,
        );
      });
    }
  }
  return {
    content: [{ type: 'text', text: JSON.stringify(answer) }],
    structuredContent: answer,
  };
}

beforeEach(async () => {
  configDir = mkdtempSync(join(tmpdir(), 'fullstory-cli-sessions-'));
  toolCalls.length = 0;
  answers = {};
  fake = await startFakeFullstory({ mcp: tool });
});

afterEach(async () => {
  await fake.close();
  rmSync(configDir, { recursive: true, force: true });
});

function fullstory(args: string[], env: Record<string, string> = {}, stdin?: string) {
  return runCli(
    args,
    {
      FULLSTORY_CONFIG_DIR: configDir,
      FULLSTORY_API_URL: fake.url,
      FULLSTORY_API_KEY: 'na1.key',
      ...env,
    },
    stdin,
  );
}

const text = { FULLSTORY_OUTPUT: 'text' };
const noLogin = { FULLSTORY_API_KEY: '' };

const ana = {
  device_id: '111',
  session_id: '222',
  session_url: 'https://app.example/session/111:222',
  user_id: '333',
  email: 'ana@example.com',
  display_name: 'Ana',
  last_event_at: '2026-01-02T03:04:05Z',
  num_events: 12,
};
const bo = {
  device_id: '444',
  session_id: '555',
  session_url: 'https://app.example/session/444:555',
  user_id: '666',
  email: 'bo@example.com',
  last_event_at: '2026-01-03T03:04:05Z',
  num_events: 3,
};

describe('sessions list', () => {
  it('prints a row per user and how many sessions match', async () => {
    answers.v2_get_sessions = { valid: true, sessions: [ana, bo], matching_sessions: 9 };
    const result = await fullstory(['sessions', 'list', '--segment', 's1'], text);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      [
        'User             User ID  Last event        Events  URL',
        'ana@example.com  333      2026-01-02 03:04  12      https://app.example/session/111:222',
        'bo@example.com   666      2026-01-03 03:04  3       https://app.example/session/444:555',
        '2 shown, 9 sessions match.',
        '',
      ].join('\n'),
    );
  });

  it('shows the display name when a row has no email', async () => {
    const { email: _email, ...noEmail } = ana;
    answers.v2_get_sessions = { valid: true, sessions: [noEmail], matching_sessions: 1 };
    const result = await fullstory(['sessions', 'list', '--segment', 's1'], text);
    expect(result.stdout.split('\n')[1]).toMatch(/^Ana +333 /);
  });

  it('says one session matches', async () => {
    answers.v2_get_sessions = { valid: true, sessions: [ana], matching_sessions: 1 };
    const result = await fullstory(['sessions', 'list', '--segment', 's1'], text);
    expect(result.stdout.split('\n').at(-2)).toBe('1 shown, 1 session matches.');
  });

  it('counts sessions and users with --all-sessions', async () => {
    answers.get_sessions = { sessions: [ana], matching_sessions: 1 };
    const result = await fullstory(['sessions', 'list', '--segment', 's1', '--all-sessions'], text);
    expect(result.stdout.split('\n').at(-2)).toBe('1 session of 1 user shown, 1 session matches.');
    expect(toolCalls).toEqual([
      {
        name: 'get_sessions',
        args: { segment_id: 's1', limit: 10, include_matching_sessions: true },
      },
    ]);
  });

  it('says so when no session matches, with no count line', async () => {
    answers.v2_get_sessions = { valid: true, sessions: [], matching_sessions: 0 };
    const result = await fullstory(['sessions', 'list', '--segment', 's1'], text);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('No sessions.\n');
  });

  it('keeps a 64-bit number on the wire exact in JSON', async () => {
    answers.v2_get_sessions = {
      raw: '{"valid":true,"sessions":[{"device_id":1234567890123456789,"session_id":"9","user_id":1234567890123456789}],"matching_sessions":1}',
    };
    const result = await fullstory(['sessions', 'list', '--segment', 's1']);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).sessions).toEqual([
      { device_id: '1234567890123456789', session_id: '9', user_id: '1234567890123456789' },
    ]);
  });

  it('keeps a 64-bit number exact when the tool sends only text', async () => {
    answers.v2_get_sessions = {
      text: '{"valid":true,"sessions":[{"device_id":1234567890123456789,"session_id":"9"}]}',
    };
    const result = await fullstory(['sessions', 'list', '--segment', 's1']);
    expect(JSON.parse(result.stdout).sessions[0].device_id).toBe('1234567890123456789');
  });

  it('sends --limit and --offset', async () => {
    answers.v2_get_sessions = { valid: true, sessions: [] };
    await fullstory(['sessions', 'list', '--segment', 's1', '--limit', '3', '--offset', '5']);
    expect(toolCalls).toEqual([
      { name: 'v2_get_sessions', args: { segment_id: 's1', limit: 3, offset: 5 } },
    ]);
  });

  it.each([[['--limit', '51']], [['--limit', '0']], [['--offset=-1']]])(
    'exit 2 for %j, before the login',
    async flags => {
      const result = await fullstory(['sessions', 'list', '--segment', 's1', ...flags], noLogin);
      expect(result.status).toBe(2);
      expect(toolCalls).toEqual([]);
    },
  );

  it('leaves the User column blank for a row with no email or name', async () => {
    const row = { device_id: '1', session_id: '2', user_id: '12345678901234567891' };
    answers.v2_get_sessions = { valid: true, sessions: [row] };
    const result = await fullstory(['sessions', 'list', '--segment', 's1'], text);
    expect(result.stdout.split('\n')[1]?.match(/12345678901234567891/g)).toHaveLength(1);
    const json = await fullstory(['sessions', 'list', '--segment', 's1']);
    expect(JSON.parse(json.stdout).sessions).toEqual([row]);
  });

  it('trims the segment ID', async () => {
    answers.v2_get_sessions = { valid: true, sessions: [] };
    await fullstory(['sessions', 'list', '--segment', ' s1 ']);
    expect(toolCalls).toEqual([{ name: 'v2_get_sessions', args: { segment_id: 's1', limit: 10 } }]);
  });

  it.each([[['--segment', '  ']], [['--metric', '']]])(
    'exit 2 for a blank source %j, before the login',
    async flags => {
      const result = await fullstory(['sessions', 'list', ...flags], noLogin);
      expect(result.status).toBe(2);
      expect(errorOf(result).message).toBe('Pass --segment, --file or --metric.');
    },
  );

  it('refuses --all-sessions with --file, before the login', async () => {
    const result = await fullstory(
      ['sessions', 'list', '--file', '-', '--all-sessions'],
      noLogin,
      '{}',
    );
    expect(result.status).toBe(2);
    expect(errorOf(result).message).toContain('cannot also be provided when using --all-sessions');
  });

  it('reads a bad filter file before the login', async () => {
    const result = await fullstory(
      ['sessions', 'list', '--file', '/nonexistent/filter.json'],
      noLogin,
    );
    expect(result.status).toBe(2);
    expect(errorOf(result).message).toContain("Can't read");
  });

  it('exit 3 without a login once the checks pass', async () => {
    const result = await fullstory(['sessions', 'list', '--segment', 's1'], noLogin);
    expect(result.status).toBe(3);
  });

  it.each([
    [
      'issues',
      [
        { path: 'definition.filter.did[0].event', message: 'unknown event\r\nkind' },
        { path: 'definition.filter.did[0].event', message: 'unknown event\r\nkind' },
        { path: 'definition.filter.user[0]', message: 'user[0] needs an op' },
        {
          path: 'definition.filter.user[1].op',
          message: 'bad op',
          allowed: ['is'],
          allowed_omitted: 2,
        },
      ],
    ],
    ['no issues', []],
  ])('reports a bad filter as segments create --file does: %s', async (_name, issues) => {
    answers.v2_get_sessions = { valid: false, issues };
    answers.v2_build_segment = { valid: false, issues };
    const list = await fullstory(['sessions', 'list', '--file', '-'], {}, '{}');
    const create = await fullstory(['analytics', 'segments', 'create', '--file', '-'], {}, '{}');
    expect(list.status).toBe(4);
    expect(errorOf(list)).toEqual(errorOf(create));
    // The repeated problem prints once.
    const repeated = String(errorOf(list).message).match(/unknown event\s+kind/g) ?? [];
    expect(repeated).toHaveLength(issues.length > 0 ? 1 : 0);
    const listText = await fullstory(['sessions', 'list', '--file', '-'], text, '{}');
    const createText = await fullstory(
      ['analytics', 'segments', 'create', '--file', '-'],
      text,
      '{}',
    );
    expect(listText.stderr).toBe(createText.stderr);
  });

  const noSegment = {
    code: 'invalid_spec',
    message: 'No segment "nope" in this org.',
    hint: 'Find one with fullstory analytics segments list --search <name>.',
  };

  it.each([
    ['v2', [], { v2_get_sessions: { error: 'segment nope: NotFound' } }],
    [
      'the v1 fallback',
      [],
      {
        get_sessions: { error: 'rpc error: code = NotFound desc = unable to find segment "nope"' },
      },
    ],
    [
      '--all-sessions',
      ['--all-sessions'],
      { get_sessions: { error: 'unable to find segment "nope"' } },
    ],
  ])('exit 4 with a hint for a missing segment, on %s', async (_name, flags, tools) => {
    Object.assign(answers, tools);
    const result = await fullstory(['sessions', 'list', '--segment', 'nope', ...flags]);
    expect(result.status).toBe(4);
    expect(errorOf(result)).toEqual(noSegment);
  });

  it('exit 4 with a hint for a missing metric', async () => {
    answers.get_sessions = {
      error: 'rpc error: code = NotFound desc = unable to find metric "m1"',
    };
    const result = await fullstory(['sessions', 'list', '--metric', 'm1']);
    expect(result.status).toBe(4);
    expect(errorOf(result)).toEqual({
      code: 'invalid_spec',
      message: 'No metric "m1" in this org.',
      hint: 'Find one with fullstory analytics metrics list --search <name>.',
    });
  });

  it('exit 3 for a segment you cannot see', async () => {
    answers.v2_get_sessions = { error: 'segment s1: PermissionDenied' };
    const result = await fullstory(['sessions', 'list', '--segment', 's1']);
    expect(result.status).toBe(3);
    expect(errorOf(result).message).toBe('You don\'t have access to segment "s1".');
  });

  it('drops the filter path prefix from each issue', async () => {
    answers.v2_get_sessions = {
      valid: false,
      issues: [{ path: 'definition.filter.did[0].event', message: 'unknown event' }],
    };
    const result = await fullstory(['sessions', 'list', '--file', '-'], {}, '{}');
    expect(errorOf(result).message).toBe(
      'Fullstory rejected the filter:\n  did[0].event: unknown event',
    );
  });
});

describe('sessions events', () => {
  it('prints the events of a session', async () => {
    answers.get_session_events = { events: 'notes\n<<<BEGIN SESSION DATA>>>\n00:01 Click^Buy\n' };
    const result = await fullstory(['sessions', 'events', ' 111:222 '], text);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('00:01 Click Buy\n');
    expect(toolCalls).toEqual([{ name: 'get_session_events', args: { session_id: '111:222' } }]);
  });

  it('takes a pair of client UUIDs, even one that starts with a letter', async () => {
    answers.get_session_events = { events: 'x' };
    const pair = 'a1b2c3d4-0000-4000-8000-000000000001:b1b2c3d4-0000-4000-8000-000000000002';
    const result = await fullstory(['sessions', 'events', pair]);
    expect(result.status).toBe(0);
    expect(toolCalls).toEqual([{ name: 'get_session_events', args: { session_id: pair } }]);
  });

  it('says so when the session has no events, in text and JSON', async () => {
    answers.get_session_events = { events: '' };
    const result = await fullstory(['sessions', 'events', '111:222'], text);
    expect(result.stdout).toBe('No events.\n');
    const json = await fullstory(['sessions', 'events', '111:222']);
    expect(JSON.parse(json.stdout)).toEqual({ session: '111:222', events: '' });
  });

  it.each([
    ['2026-01-02T03:04:05Z', '2026-01-02T04:05:00.5+01:00'],
    ['2026-01-02', '2026-01-03'],
    ['2026-01-02T03:04', '2026-01-02T03:05'],
    ['2026-01-01T10:00:00+05:00', '2026-01-01T06:00:00Z'],
    ['2026-01-01T00:00:00.2Z', '2026-01-01T00:00:00.7Z'],
  ])('sends --from %s and --to %s as the time window', async (from, to) => {
    answers.get_session_events = { events: 'x' };
    const result = await fullstory([
      'sessions',
      'events',
      'https://app.example/session/111:222',
      '--from',
      from,
      '--to',
      to,
    ]);
    expect(result.status).toBe(0);
    expect(toolCalls).toEqual([
      {
        name: 'get_session_events',
        args: {
          session_id: 'https://app.example/session/111:222',
          start_time: from,
          end_time: to,
        },
      },
    ]);
  });

  it.each([
    [['garbage'], '"garbage" is not a session URL or a <device>:<session> ID.'],
    [['https://'], '"https://" is not a session URL or a <device>:<session> ID.'],
    [['ana@example.com'], '"ana@example.com" is not a session URL or a <device>:<session> ID.'],
    [
      ['https://example.com/'],
      '"https://example.com/" is not a session URL or a <device>:<session> ID.',
    ],
    [
      ['https://app.example/ui/o-1-na1/trace/abc'],
      '"https://app.example/ui/o-1-na1/trace/abc" is not a session URL or a <device>:<session> ID.',
    ],
    [
      ['1:2', '--from', '2026-01-01T00:00:00.5Z', '--to', '2026-01-01T00:00:00.5Z'],
      'The range starts at "2026-01-01T00:00:00.5Z" and ends at the same time.',
    ],
    [
      ['1:2', '--from', 'yesterday', '--to', '2026-01-02'],
      '"yesterday" is not a time like 2026-01-31T14:30:00Z.',
    ],
    [
      ['1:2', '--from', '1700000000', '--to', '1800000000'],
      '"1700000000" is not a time like 2026-01-31T14:30:00Z.',
    ],
    [
      ['1:2', '--from', '2026-01-02', '--to', '2026-02-30'],
      '"2026-02-30" is not a time like 2026-01-31T14:30:00Z.',
    ],
    [
      ['1:2', '--from', '2026-01-02T24:00', '--to', '2026-01-03'],
      '"2026-01-02T24:00" is not a time like 2026-01-31T14:30:00Z.',
    ],
    [
      ['1:2', '--from', '2026-01-02T03:60', '--to', '2026-01-03'],
      '"2026-01-02T03:60" is not a time like 2026-01-31T14:30:00Z.',
    ],
    [
      ['1:2', '--from', '2026-01-02T03:04:60Z', '--to', '2026-01-03'],
      '"2026-01-02T03:04:60Z" is not a time like 2026-01-31T14:30:00Z.',
    ],
    [
      ['1:2', '--from', '2026-01-02T03:04:05+24:00', '--to', '2026-01-03'],
      '"2026-01-02T03:04:05+24:00" is not a time like 2026-01-31T14:30:00Z.',
    ],
    [
      ['1:2', '--from', '2026-01-02T03:04:05+01:60', '--to', '2026-01-03'],
      '"2026-01-02T03:04:05+01:60" is not a time like 2026-01-31T14:30:00Z.',
    ],
    [
      ['1:2', '--from', '2026-01-02T03:04:05', '--to', '2026-01-03'],
      '"2026-01-02T03:04:05" is not a time like 2026-01-31T14:30:00Z.',
    ],
    [
      ['1:2', '--from', '2026-12-02T00:00:00Z', '--to', '2026-12-01T00:00:00Z'],
      'The range starts at "2026-12-02T00:00:00Z", after it ends at "2026-12-01T00:00:00Z".',
    ],
    [
      // 10:00-05:00 is 15:00Z, after the end.
      ['1:2', '--from', '2026-01-01T10:00:00-05:00', '--to', '2026-01-01T12:00:00Z'],
      'The range starts at "2026-01-01T10:00:00-05:00", after it ends at "2026-01-01T12:00:00Z".',
    ],
    [
      ['1:2', '--from', '2026-12-02', '--to', '2026-12-02T00:00:00Z'],
      'The range starts at "2026-12-02" and ends at the same time.',
    ],
  ])('exit 2 for %j, before the login', async (args, message) => {
    const result = await fullstory(['sessions', 'events', ...args], noLogin);
    expect(result.status).toBe(2);
    expect(errorOf(result)).toMatchObject({ code: 'usage', message });
  });

  it.each([
    [['  '], []],
    [
      ['1:2', '--from', ' ', '--to', '2026-01-02'],
      ['1:2', '--to', '2026-01-02'],
    ],
    [
      ['1:2', '--from', '2026-01-02', '--to', ''],
      ['1:2', '--from', '2026-01-02'],
    ],
  ])('%j exits 2 like %j, before the login', async (blank, missing) => {
    const withBlank = await fullstory(['sessions', 'events', ...blank], noLogin);
    const withMissing = await fullstory(['sessions', 'events', ...missing], noLogin);
    expect(withBlank.status).toBe(2);
    expect(errorOf(withBlank)).toEqual(errorOf(withMissing));
  });

  it('sends no window when both sides are blank', async () => {
    answers.get_session_events = { events: 'x' };
    const result = await fullstory(['sessions', 'events', '1:2', '--from', ' ', '--to', '']);
    expect(result.status).toBe(0);
    expect(toolCalls).toEqual([{ name: 'get_session_events', args: { session_id: '1:2' } }]);
  });

  it('exit 3 without a login once the checks pass', async () => {
    const result = await fullstory(['sessions', 'events', '1:2'], noLogin);
    expect(result.status).toBe(3);
  });

  it('exit 4 with a hint for a session the org cannot see', async () => {
    answers.get_session_events = {
      error: 'rpc error: code = PermissionDenied desc = session 1:2 is not accessible in this org',
    };
    const result = await fullstory(['sessions', 'events', '1:2']);
    expect(result.status).toBe(4);
    expect(errorOf(result)).toEqual({
      code: 'invalid_spec',
      message: 'No session "1:2" in this org.',
      hint: 'Check --org, or copy the session URL from Fullstory again.',
    });
  });

  it('exit 2 for a session URL of another org, with no call', async () => {
    const result = await fullstory([
      'sessions',
      'events',
      'https://app.example/ui/o-2-na1/session/1:2',
      '--org',
      'o-1-na1',
    ]);
    expect(result.status).toBe(2);
    expect(errorOf(result)).toEqual({
      code: 'usage',
      message: 'The session URL is for org "o-2-na1", not "o-1-na1".',
      hint: 'Run it again with --org o-2-na1.',
    });
    expect(toolCalls).toEqual([]);
  });

  it('sends a session URL of the same org', async () => {
    answers.get_session_events = { events: 'x' };
    const url = 'https://app.example/ui/o-1-na1/session/1:2';
    const result = await fullstory(['sessions', 'events', url, '--org', 'o-1-na1']);
    expect(result.status).toBe(0);
    expect(toolCalls).toEqual([
      { name: 'get_session_events', args: { session_id: url, org_id: 'o-1-na1' } },
    ]);
  });
});

describe('sessions review', () => {
  it('prints the review', async () => {
    answers['review-summary'] = { text: '<session-data>\nUser: Ana^Lopez\n</session-data>' };
    const result = await fullstory(['sessions', 'review', ' 111:222 '], text);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('User: Ana Lopez\n');
    expect(toolCalls).toEqual([
      { name: 'review-summary', args: { device_id: '111', session_id: '222' } },
    ]);
  });

  it.each([
    [[], 'Pass one session, --trace or --uid.'],
    [['  '], 'Pass one session, --trace or --uid.'],
    [['--trace', ' ', '--uid', ''], 'Pass one session, --trace or --uid.'],
    [['1:2', '--trace', 't1'], 'Pass one session, --trace or --uid.'],
    [['https://'], '"https://" is not a session URL, a <device>:<session> ID or an email.'],
    [['https://['], '"https://[" is not a session URL, a <device>:<session> ID or an email.'],
    [
      ['https://example.com/'],
      '"https://example.com/" is not a session URL, a <device>:<session> ID or an email.',
    ],
    [['a\u001b[2Jb'], '"a\\u001b[2Jb" is not a session URL, a <device>:<session> ID or an email.'],
    [
      ['mailto:ana@example.com'],
      '"mailto:ana@example.com" is not a session URL, a <device>:<session> ID or an email.',
    ],
    [
      ['https://app.example/ui/o-1-na1/trace/abc/x'],
      '"https://app.example/ui/o-1-na1/trace/abc/x" is not a session URL, a <device>:<session> ID or an email.',
    ],
  ])('exit 2 for %j, before the login', async (args, message) => {
    const result = await fullstory(['sessions', 'review', ...args], noLogin);
    expect(result.status).toBe(2);
    expect(errorOf(result)).toEqual({
      code: 'usage',
      message,
      hint: 'Copy the session URL from Fullstory, or an ID from fullstory sessions list.',
    });
  });

  it.each([
    'HTTPS://app.example/ui/o-1-na1/session/1:2',
    'https:///app.example/ui/o-1-na1/session/1:2',
    'https://\\app.example/ui/o-1-na1/session/1:2',
    'https://\tapp.example/ui/o-1-na1/session/1:2',
    'https://ana@app.example/ui/o-1-na1/session/1:2',
  ])('refuses %s before the login, as the tools cannot read it', async url => {
    const result = await fullstory(['sessions', 'review', url], noLogin);
    expect(result.status).toBe(2);
    expect(toolCalls).toEqual([]);
  });

  it('reads a URL with an @ in it as a URL, not an email', async () => {
    answers['review-summary'] = { text: 'x' };
    const url = 'https://app.example/ui/o-1-na1/session/1:2?by=ana@example.com';
    const result = await fullstory(['sessions', 'review', url]);
    expect(result.status).toBe(0);
    expect(toolCalls).toEqual([{ name: 'review-summary', args: { session_url: url } }]);

    const notSession = await fullstory(['sessions', 'review', 'https://ana@example.com/'], noLogin);
    expect(notSession.status).toBe(2);
    expect(errorOf(notSession).message).toBe(
      '"https://ana@example.com/" is not a session URL, a <device>:<session> ID or an email.',
    );
  });

  it('trims --uid', async () => {
    answers['review-summary'] = { text: 'x' };
    await fullstory(['sessions', 'review', '--uid', ' u1 ']);
    expect(toolCalls).toEqual([{ name: 'review-summary', args: { user_uid: 'u1' } }]);
  });

  it('exit 3 without a login once the checks pass', async () => {
    const result = await fullstory(['sessions', 'review', '1:2'], noLogin);
    expect(result.status).toBe(3);
  });

  it('exit 2 for a session URL of another org, with no call', async () => {
    const result = await fullstory([
      'sessions',
      'review',
      'https://app.example/ui/o-2-na1/session/1:2',
      '--org',
      'o-1-na1',
    ]);
    expect(result.status).toBe(2);
    expect(errorOf(result)).toEqual({
      code: 'usage',
      message: 'The session URL is for org "o-2-na1", not "o-1-na1".',
      hint: 'Run it again with --org o-2-na1.',
    });
    expect(toolCalls).toEqual([]);
  });

  const atTerminal = [
    '--import',
    fileURLToPath(new URL('./fixtures/person-at-terminal.ts', import.meta.url)),
  ];

  it.each([
    ['done', { text: 'x' }],
    ['!', { error: 'review failed' }],
  ])('stops the progress line with %s at a terminal', async (end, answer) => {
    answers['review-summary'] = answer;
    const result = await runCli(
      ['sessions', 'review', '1:2'],
      {
        FULLSTORY_CONFIG_DIR: configDir,
        FULLSTORY_API_URL: fake.url,
        FULLSTORY_API_KEY: 'na1.key',
      },
      undefined,
      atTerminal,
    );
    expect(result.stderr).toContain(`Reviewing the session... ${end}`);
  });
});

describe('users get', () => {
  const user = {
    user_id: '333',
    display_name: 'Ana',
    email: 'ana@example.com',
    total_sessions: 2,
    sessions: [ana, { ...ana, session_id: '223' }],
  };

  it('prints the user and their sessions', async () => {
    answers.get_user_details = user;
    const result = await fullstory(['users', 'get', '333'], text);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      [
        'Ana <ana@example.com>',
        '2 sessions',
        'Last event        Events  URL',
        '2026-01-02 03:04  12      https://app.example/session/111:222',
        '2026-01-02 03:04  12      https://app.example/session/111:222',
        '',
      ].join('\n'),
    );
    expect(toolCalls).toEqual([{ name: 'get_user_details', args: { user_id: '333' } }]);
  });

  it('says 1 session, and prints the email once when there is no display name', async () => {
    answers.get_user_details = {
      user_id: '333',
      email: 'ana@example.com',
      total_sessions: 1,
      sessions: [ana],
    };
    const result = await fullstory(['users', 'get', '333'], text);
    expect(result.stdout.split('\n').slice(0, 2)).toEqual(['ana@example.com', '1 session']);
  });

  it('keeps the user line on one line', async () => {
    answers.get_user_details = {
      user_id: '333',
      display_name: 'A\nna',
      email: 'a@x',
      sessions: [],
    };
    const result = await fullstory(['users', 'get', '333'], text);
    expect(result.stdout.split('\n')[0]).toBe('A na <a@x>');
  });

  it.each([
    ['--segment', 's1', 'No sessions in this segment.'],
    ['--metric', 'm1', 'No sessions in this metric.'],
  ])('names the filter when %s leaves no sessions', async (flag, id, line) => {
    answers.get_user_details = {
      user_id: '333',
      display_name: 'Ana',
      total_sessions: 42,
      sessions: [],
    };
    const result = await fullstory(['users', 'get', '333', flag, id], text);
    expect(result.stdout).toBe(`Ana\n42 sessions\n${line}\n`);
  });

  it('says so when the user has no sessions', async () => {
    answers.get_user_details = { user_id: '333', display_name: 'Ana', sessions: [] };
    const result = await fullstory(['users', 'get', '333'], text);
    expect(result.stdout).toBe('Ana\nNo sessions.\n');
  });

  it('says no sessions once when the count is 0', async () => {
    answers.get_user_details = {
      user_id: '333',
      display_name: 'Ana',
      total_sessions: 0,
      sessions: [],
    };
    const result = await fullstory(['users', 'get', '333'], text);
    expect(result.stdout).toBe('Ana\n0 sessions\n');
  });

  it('keeps 64-bit custom properties exact', async () => {
    answers.get_user_details = {
      raw: '{"user_id":1234567890123456789,"user_vars":"{\\"n\\":1234567890123456789}","sessions":[]}',
    };
    const result = await fullstory(['users', 'get', '1234567890123456789']);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      user_id: '1234567890123456789',
      properties: { n: '1234567890123456789' },
      sessions: [],
    });
  });

  it('finds the user by email first, with room to list several', async () => {
    answers.v2_get_sessions = { valid: true, sessions: [ana] };
    answers.get_user_details = user;
    const result = await fullstory(['users', 'get', ' ana@example.com ']);
    expect(result.status).toBe(0);
    expect(toolCalls).toEqual([
      {
        name: 'v2_get_sessions',
        args: {
          filter: { user: [{ field: 'user_email', op: 'is', value: 'ana@example.com' }] },
          limit: 10,
        },
      },
      { name: 'get_user_details', args: { user_id: '333' } },
    ]);
  });

  it('looks up a name that starts with a digit as an email name', async () => {
    answers.v2_get_sessions = { valid: true, sessions: [ana] };
    answers.get_user_details = user;
    await fullstory(['users', 'get', '1ana']);
    expect(toolCalls[0]).toEqual({
      name: 'v2_get_sessions',
      args: {
        filter: { user: [{ field: 'user_email', op: 'starts_with', value: '1ana@' }] },
        limit: 10,
      },
    });
  });

  it.each([
    'failed to fetch user 999',
    'rpc error: code = Internal desc = failed to fetch user 999',
  ])('exit 4 with a hint for a user the org does not have: %s', async error => {
    answers.get_user_details = { error };
    const result = await fullstory(['users', 'get', '999']);
    expect(result.status).toBe(4);
    expect(errorOf(result)).toEqual({
      code: 'invalid_spec',
      message: 'Fullstory couldn\'t find user "999".',
      hint: 'Check the ID, or look the user up by email, --name or --uid.',
    });
  });

  it('keeps other tool errors as they are', async () => {
    answers.get_user_details = { error: 'failed to fetch user 998' };
    const result = await fullstory(['users', 'get', '999']);
    expect(errorOf(result).message).toContain('failed to fetch user 998');
  });

  it('refuses an ID too big for a user ID, before the login', async () => {
    const result = await fullstory(['users', 'get', '99999999999999999999'], noLogin);
    expect(result.status).toBe(2);
    expect(errorOf(result)).toEqual({
      code: 'usage',
      message: '"99999999999999999999" is too big for a Fullstory user ID.',
      hint: 'Check the ID, or look the user up by email, --name or --uid.',
    });
  });

  it('sends --limit', async () => {
    answers.get_user_details = user;
    await fullstory(['users', 'get', '5', '--limit', '3']);
    expect(toolCalls).toEqual([{ name: 'get_user_details', args: { user_id: '5', limit: 3 } }]);
  });

  it.each([[['--segment', 's', '--metric', 'm']], [['--limit', '51']], [['--limit', '0']]])(
    'exit 2 for %j, before the login',
    async flags => {
      const result = await fullstory(['users', 'get', '5', ...flags], noLogin);
      expect(result.status).toBe(2);
      expect(toolCalls).toEqual([]);
    },
  );

  it.each([
    [['nobody@example.com'], 'No user with email "nobody@example.com".'],
    [['nobody'], 'No user with an email starting "nobody@".'],
    [['--name', ' Ana\tLopez '], 'No user named "Ana\\tLopez".'],
    [['--uid', 'a\u001b[2J'], 'No user with uid "a\\u001b[2J".'],
  ])('exit 4 with a hint when no user matches %j', async (args, message) => {
    answers.v2_get_sessions = { valid: true, sessions: [] };
    const result = await fullstory(['users', 'get', ...args]);
    expect(result.status).toBe(4);
    expect(errorOf(result)).toEqual({
      code: 'invalid_spec',
      message,
      hint: 'Check the spelling, or look the user up by email, --name or --uid.',
    });
  });

  it('exit 2 with the choices when several users match', async () => {
    answers.v2_get_sessions = {
      valid: true,
      sessions: [ana, bo, { ...bo, user_id: '777', display_name: 'B\u001b[2Jo' }],
    };
    const result = await fullstory(['users', 'get', '--name', 'x']);
    expect(result.status).toBe(2);
    expect(errorOf(result)).toEqual({
      code: 'usage',
      message: [
        'More than one user named "x":',
        '  333  "Ana"  "ana@example.com"',
        '  666  "bo@example.com"',
        '  777  "B\\u001b[2Jo"  "bo@example.com"',
      ].join('\n'),
      hint: 'Pass the user ID of the one you want.',
    });
  });

  it('says how many more users match than it lists', async () => {
    answers.v2_get_sessions = { valid: true, sessions: [ana, bo], matching_users: 25 };
    const result = await fullstory(['users', 'get', 'ana']);
    expect(result.status).toBe(2);
    expect(errorOf(result).message).toBe(
      [
        'More than one user with an email starting "ana@":',
        '  333  "Ana"  "ana@example.com"',
        '  666  "bo@example.com"',
        '  and 23 more',
      ].join('\n'),
    );
  });

  it('says "and 1 more" when one more user matches', async () => {
    answers.v2_get_sessions = { valid: true, sessions: [ana, bo], matching_users: 3 };
    const result = await fullstory(['users', 'get', 'ana']);
    expect(errorOf(result).message.split('\n').at(-1)).toBe('  and 1 more');
  });

  it.each([
    [[], 'Pass a user, --name or --uid.'],
    [['  ', '--name', ''], 'Pass a user, --name or --uid.'],
    [['ana', '--uid', 'u1'], 'Pass a user, --name or --uid, not more than one.'],
    [['--name', 'Ana', '--uid', 'u1'], 'Pass a user, --name or --uid, not more than one.'],
  ])('exit 2 for %j, before the login', async (args, message) => {
    const result = await fullstory(['users', 'get', ...args], noLogin);
    expect(result.status).toBe(2);
    expect(errorOf(result)).toEqual({
      code: 'usage',
      message,
      hint: 'See the examples in fullstory users get --help.',
    });
  });

  it('exit 3 asking for the user ID on an org that cannot look users up', async () => {
    const result = await fullstory(['users', 'get', 'ana@example.com']);
    expect(result.status).toBe(3);
    expect(errorOf(result)).toEqual({
      code: 'auth',
      message: "This org can't look users up by email, name or uid yet.",
      hint: 'Pass the Fullstory user ID.',
    });
  });

  it.each([
    ['--segment', 's9', 'unable to find segment "s9"', 'No segment "s9" in this org.'],
    [
      '--metric',
      'm9',
      'rpc error: code = NotFound desc = unable to find metric "m9"',
      'No metric "m9" in this org.',
    ],
  ])('exit 4 with a hint for a missing %s', async (flag, id, error, message) => {
    answers.get_user_details = { error };
    const result = await fullstory(['users', 'get', '333', flag, id]);
    expect(result.status).toBe(4);
    expect(errorOf(result)).toMatchObject({ code: 'invalid_spec', message });
  });

  it('trims --segment', async () => {
    answers.get_user_details = user;
    await fullstory(['users', 'get', '333', '--segment', ' s1 ']);
    expect(toolCalls).toEqual([
      { name: 'get_user_details', args: { user_id: '333', segment_id: 's1' } },
    ]);
  });

  it('exit 3 without a login once the checks pass', async () => {
    const result = await fullstory(['users', 'get', '333'], noLogin);
    expect(result.status).toBe(3);
  });
});
