import { describe, expect, it } from 'vitest';
import {
  detectAgent,
  isCI,
  isPersonAtTerminal,
  printable,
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

  it('puts the text on one line with nothing a terminal acts on', () => {
    expect(printable(tricky)).toBe('a  b c d e  [31mred ]0;title      end');
  });

  it('keeps line breaks and tabs when asked, a CRLF as one newline', () => {
    expect(printable(tricky, { keepLineBreaks: true })).toBe(
      'a\nb\nc d\te  [31mred ]0;title      end',
    );
  });

  it('leaves plain text alone', () => {
    expect(printable('Plain text, with "quotes" and ünïcode.')).toBe(
      'Plain text, with "quotes" and ünïcode.',
    );
  });
});
