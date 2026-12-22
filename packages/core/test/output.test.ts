import { describe, expect, it } from 'vitest';
import {
  detectAgent,
  isCI,
  isPersonAtTerminal,
  plural,
  printable,
  quoted,
  resolveOutputMode,
} from '../src/output.ts';

const terminal = { stdinIsTTY: true, stdoutIsTTY: true };
const pipe = { stdinIsTTY: true, stdoutIsTTY: false };

describe('detectAgent', () => {
  it('finds no agent in a plain shell', () => {
    expect(detectAgent({})).toBeUndefined();
  });

  it('reads the agent name from AI_AGENT', () => {
    expect(detectAgent({ AI_AGENT: 'my-agent' })).toBe('my-agent');
  });

  it.each([
    ['CLAUDECODE', 'claude-code'],
    ['CODEX_SANDBOX', 'codex'],
    ['CURSOR_AGENT', 'cursor'],
    ['GEMINI_CLI', 'gemini-cli'],
  ])('recognizes %s as %s', (envVar, agent) => {
    expect(detectAgent({ [envVar]: '1' })).toBe(agent);
  });

  it.each([[{ AI_AGENT: '0' }], [{ AI_AGENT: 'false' }], [{ CLAUDECODE: '0' }]])(
    'reads %j as no agent',
    env => {
      expect(detectAgent(env)).toBeUndefined();
    },
  );

  it('lets FULLSTORY_AGENT=0 turn detection off', () => {
    expect(detectAgent({ FULLSTORY_AGENT: '0', CLAUDECODE: '1' })).toBeUndefined();
  });

  it('lets FULLSTORY_AGENT=1 force agent mode', () => {
    expect(detectAgent({ FULLSTORY_AGENT: 'true' })).toBe('unknown');
  });
});

describe('isCI', () => {
  it.each([
    [{}, false],
    [{ CI: 'true' }, true],
    [{ CI: '1' }, true],
    [{ CI: 'false' }, false],
    [{ CI: '0', GITHUB_ACTIONS: 'true' }, false],
    [{ GITHUB_ACTIONS: 'true' }, true],
  ])('%j is %s', (env, expected) => {
    expect(isCI(env)).toBe(expected);
  });
});

describe('resolveOutputMode', () => {
  it('prints text for a person at a terminal', () => {
    expect(resolveOutputMode({}, terminal, false).format).toBe('text');
  });

  it('prints JSON when stdout is piped', () => {
    expect(resolveOutputMode({}, pipe, false).format).toBe('json');
  });

  it('prints JSON for an agent even in a terminal', () => {
    const mode = resolveOutputMode({ CLAUDECODE: '1' }, terminal, false);
    expect(mode).toEqual({ format: 'json', agent: 'claude-code', ci: false });
  });

  it('prints JSON with --json', () => {
    expect(resolveOutputMode({}, terminal, true).format).toBe('json');
  });

  it('lets FULLSTORY_OUTPUT win over pipe and agent detection', () => {
    expect(
      resolveOutputMode({ FULLSTORY_OUTPUT: 'text', CLAUDECODE: '1' }, pipe, false).format,
    ).toBe('text');
    expect(resolveOutputMode({ FULLSTORY_OUTPUT: 'json' }, terminal, false).format).toBe('json');
  });

  it('lets --json win over FULLSTORY_OUTPUT=text', () => {
    expect(resolveOutputMode({ FULLSTORY_OUTPUT: 'text' }, terminal, true).format).toBe('json');
  });

  it('ignores an unknown FULLSTORY_OUTPUT value', () => {
    expect(resolveOutputMode({ FULLSTORY_OUTPUT: 'yaml' }, terminal, false).format).toBe('text');
  });
});

describe('isPersonAtTerminal', () => {
  it('is true only for text output, no agent, no CI and both ends a TTY', () => {
    const person = resolveOutputMode({}, terminal, false);
    expect(isPersonAtTerminal(person, terminal)).toBe(true);
    expect(isPersonAtTerminal(person, { stdinIsTTY: false, stdoutIsTTY: true })).toBe(false);
    expect(isPersonAtTerminal(resolveOutputMode({ CI: 'true' }, terminal, false), terminal)).toBe(
      false,
    );
    expect(
      isPersonAtTerminal(
        resolveOutputMode({ FULLSTORY_OUTPUT: 'text', CLAUDECODE: '1' }, terminal, false),
        terminal,
      ),
    ).toBe(false);
  });
});

describe('printable', () => {
  const tricky = 'a\r\nb\nc\rd\te \u001b[31mred\u001b]0;title\u0007 \u0000\u0085\u2028\u2029end';

  it('puts the text on one line with nothing a terminal acts on but color', () => {
    expect(printable(tricky)).toBe('a  b c d e \u001b[31mred     end');
  });

  it('keeps line breaks and tabs when asked, a CRLF as one newline', () => {
    expect(printable(tricky, { keepLineBreaks: true })).toBe('a\nb\nc d\te \u001b[31mred     end');
  });

  it('keeps color sequences as they are', () => {
    const colored =
      '\u001b[1;31mbold red\u001b[0m and \u001b[2mdim\u001b[22m and \u001b[38:5:1mindexed\u001b[m';
    expect(printable(colored)).toBe(colored);
  });

  it.each([
    ['hidden text', 'a\u001b[8mb'],
    ['hidden text with other attributes', 'a\u001b[1;08;31mb'],
    ['hidden text after an extended color', 'a\u001b[38;5;1;8mb'],
    ['hidden text with a sub-parameter', 'a\u001b[8:1mb'],
    ['hidden text with a sub-parameter after a color', 'a\u001b[31;8:0mb'],
  ])('removes a color sequence that hides text: %s', (_name, text) => {
    expect(printable(text)).toBe('ab');
  });

  it('keeps colors whose numbers include 8, and the code that shows hidden text', () => {
    const colored =
      'a\u001b[38;5;8mb\u001b[48;2;8;8;8mc\u001b[28md\u001b[38:5:8me\u001b[58;5;8mf\u001b[58;2;8;8;8mg';
    expect(printable(colored)).toBe(colored);
  });

  it('removes characters that override text direction', () => {
    expect(printable('invoice\u202efdp.exe \u2067x\u2069 \u202ay\u202c')).toBe(
      'invoicefdp.exe x y',
    );
  });

  // Leaving the rest of a sequence would print it as text, like "[2J".
  it.each([
    ['clear screen', 'a\u001b[2Jb'],
    ['hide cursor', 'a\u001b[?25lb'],
    ['window title ended by BEL', 'a\u001b]0;pwned\u0007b'],
    ['window title ended by ESC \\', 'a\u001b]2;pwned\u001b\\b'],
    ['link', 'a\u001b]8;;https://example.test\u001b\\b'],
    ['device control string', 'a\u001bPq#0\u001b\\b'],
    ['reset', 'a\u001bcb'],
    ['8-bit CSI', 'a\u009b2Jb'],
    ['8-bit color', 'a\u009b31mb'],
    ['private CSI that ends in m', 'a\u001b[?1mb'],
    ['CSI with an intermediate byte', 'a\u001b[1 qb'],
    ['start of string', 'a\u001bXpayload\u001b\\b'],
    ['privacy message', 'a\u001b^payload\u0007b'],
    ['application program command', 'a\u001b_payload\u001b\\b'],
    ['8-bit title ended by an 8-bit terminator', 'a\u009d0;pwned\u009cb'],
    ['8-bit device control string', 'a\u0090q\u009cb'],
  ])('removes a whole %s sequence', (_name, text) => {
    expect(printable(text)).toBe('ab');
  });

  it('removes an unfinished title sequence to the end', () => {
    expect(printable('a\u001b]0;never ends')).toBe('a');
  });

  it('leaves plain text alone', () => {
    expect(printable('Plain text, with "quotes" and ünïcode.')).toBe(
      'Plain text, with "quotes" and ünïcode.',
    );
  });
});

describe('quoted', () => {
  it('writes control, format and separator characters as escapes', () => {
    const value = 'a\u0007\u007f\u009f\u00ad\u200b\u202e\u2028\u2029\u{e0001}b';
    const text = quoted(value);
    expect(text).toBe(String.raw`"a\u0007\u007f\u009f\u00ad\u200b\u202e\u2028\u2029\udb40\udc01b"`);
    expect(JSON.parse(text ?? '')).toBe(value);
  });

  it('keeps visible text and emoji, and escapes even a joiner', () => {
    expect(quoted({ name: 'café 😀 👩\u200d💻' })).toBe(String.raw`{"name":"café 😀 👩\u200d💻"}`);
  });

  it('writes other characters that do not show as themselves as escapes', () => {
    expect(quoted('a\u034f\ufe0f\u3164\u2800\u00a0\u3000 b')).toBe(
      String.raw`"a\u034f\ufe0f\u3164\u2800\u00a0\u3000 b"`,
    );
  });

  it('writes every character outside printable ASCII as an escape when asked', () => {
    expect(quoted('\u0430b\u00e9\u007f😀', { ascii: true })).toBe(
      String.raw`"\u0430b\u00e9\u007f\ud83d\ude00"`,
    );
  });

  it('gives undefined for a value JSON cannot hold', () => {
    expect(quoted(undefined)).toBeUndefined();
  });
});

describe('plural', () => {
  it('adds an s to any count but one', () => {
    expect(plural(1, 'session')).toBe('1 session');
    expect(plural(0, 'session')).toBe('0 sessions');
    expect(plural(2, 'user')).toBe('2 users');
  });
});
