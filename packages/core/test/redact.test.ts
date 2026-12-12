import { Args, Config, Errors, Flags } from '@oclif/core';
import { describe, expect, it } from 'vitest';
import { BaseCommand, echoesArgv, errorJsonOf, redactFlagValues } from '../src/base-command.ts';

describe('redactFlagValues', () => {
  it.each([
    ['Nonexistent flag: --apikey=na1.AAA-BBB', 'Nonexistent flag: --apikey=…'],
    ['Nonexistent flag: --api-key:na1.AAA', 'Nonexistent flag: --api-key=…'],
    ['Nonexistent flag: --apikey=na1.SEC RET', 'Nonexistent flag: --apikey=…'],
    ['Nonexistent flag: -kna1.AAA,BBB', 'Nonexistent flag: -k…'],
    ['Nonexistent flag: -k-SECRET', 'Nonexistent flag: -k…'],
    ['command -kna1.AAA not found', 'command -k… not found'],
    ['Nonexistent flag: --api.key=na1.AAA', 'Nonexistent flag: --api.key=…'],
    ['Nonexistent flag: --api/key=na1.AAA', 'Nonexistent flag: --api/key=…'],
    ['Nonexistent flag: --api:key=na1.AAA', 'Nonexistent flag: --api=…'],
    ['Nonexistent flag: -k,na1.AAA', 'Nonexistent flag: -k…'],
    ['Nonexistent flag: ---apikey=na1.AAA', 'Nonexistent flag: ---apikey=…'],
    ['Nonexistent flag: --=na1.AAA', 'Nonexistent flag: --=…'],
    ['Nonexistent flag: -=na1.AAA', 'Nonexistent flag: -=…'],
    [
      '--bb=SECRET cannot also be provided when using --aa',
      '--bb=… cannot also be provided when using --aa',
    ],
    [
      'Expected --region=SECRET to be one of: na1, eu1',
      'Expected --region=… to be one of: na1, eu1',
    ],
    [
      'Nonexistent flag: --apikey=SECRET\nSee more help with --help',
      'Nonexistent flag: --apikey=…\nSee more help with --help',
    ],
    ['command --org=o-123 not found', 'command --org=… not found'],
    [
      '  \u001b[2m--bb=AAA cannot also be provided when using --aa\u001b[22m',
      '  \u001b[2m--bb=… cannot also be provided when using --aa\u001b[22m',
    ],
  ])('hides the value in %s', (message, expected) => {
    expect(redactFlagValues(message, [])).toBe(expected);
  });

  it.each([
    ['--api-key na1.AAA', 'Nonexistent flag: --api-key na1.AAA', 'Nonexistent flag: --api-key…'],
    ['-k na1.AAA', 'Nonexistent flag: -k na1.AAA', 'Nonexistent flag: -k…'],
    ['--api key=AAA', 'Nonexistent flag: --api key=AAA', 'Nonexistent flag: --api…'],
    ['-$& AAA', 'Nonexistent flag: -$& AAA', 'Nonexistent flag: -$…'],
    [
      ' --api-key AAA',
      'command sessions:list: --api-key AAA not found',
      'command sessions:list: --api-key… not found',
    ],
    [' -k AAA', 'Unexpected argument:  -k AAA', 'Unexpected argument:  -k…'],
    [
      ' --api-key AAA',
      'Command sessions:list: --api-key AAA not found.',
      'Command sessions:list: --api-key… not found.',
    ],
    ['--api-key=AAA\r', 'command --api-key=AAA\r not found', 'command --api-key=… not found'],
    ['--api-key=AAA\nBBB', 'command --api-key=AAA\nBBB not found', 'command --api-key=… not found'],
  ])('hides what follows the space when %s is one word', (word, message, expected) => {
    expect(redactFlagValues(message, ['sessions', 'list', word])).toBe(expected);
  });

  it.each([
    'Nonexistent flag: -x\nSee more help with --help',
    'Nonexistent flag: --no-color-typo',
    'Flag --org expects a value',
    'Nonexistent flags: -x, -y',
    'Nonexistent flags: -x, --bogus',
    'command sessions-x:list not found',
    'All of the following must be provided when using --org: --api-key, --since',
  ])('leaves %s alone', message => {
    expect(redactFlagValues(message, ['sessions', 'list', '-x', 'a b'])).toBe(message);
  });
});

it('masks a longer word before a shorter one it starts with', () => {
  const message = 'Nonexistent flags: --a AAA, --a AAA-BBB';
  expect(redactFlagValues(message, ['--a AAA', '--a AAA-BBB'])).toBe(
    'Nonexistent flags: --a…, --a…',
  );
});

it("leaves oclif's --help hint alone when -help was typed", () => {
  const message = 'Nonexistent flag: -help\nSee more help with --help';
  expect(redactFlagValues(message, ['sessions', 'list', '-help'])).toBe(
    'Nonexistent flag: -h…\nSee more help with --help',
  );
});

it.each([
  ['-n --api-key AAA', 'Nonexistent flag: - --api-key AAA'],
  ['-nx AAA', 'Nonexistent flag: -x AAA'],
  ['-n_AAA', 'Nonexistent flag: -_AAA'],
  ['-nrk AAA', 'Nonexistent flag: -k AAA'],
])('hides the rest oclif echoes after eating short flags off %s', (word, message) => {
  expect(redactFlagValues(message, ['help', word])).not.toContain('AAA');
});

it('masks a typed word only where it stands alone', () => {
  expect(redactFlagValues('Nonexistent flags: -ab, --no-abc', ['-ab', '--no-abc'])).toBe(
    'Nonexistent flags: -a…, --no-abc',
  );
  expect(redactFlagValues('\u001b[2m-kAAA\u001b[22m', ['-kAAA'])).toBe('\u001b[2m-k…\u001b[22m');
  expect(redactFlagValues('\u001b[38;2;255;255;255m-kAAA', ['-kAAA'])).toBe(
    '\u001b[38;2;255;255;255m-k…',
  );
});

it('masks a long dash word quickly', () => {
  const word = `${'-'.repeat(100_000)}x`;
  const started = performance.now();
  redactFlagValues(`Nonexistent flag: ${word}`, [word]);
  expect(performance.now() - started).toBeLessThan(500);
});

it('keeps every flag after the first in a list', () => {
  expect(redactFlagValues('Nonexistent flags: --typo1=a, --typo2=b', [])).toBe(
    'Nonexistent flags: --typo1=…, --typo2=…',
  );
  expect(redactFlagValues('Unexpected arguments: x, --a=1, y, z', [])).toBe(
    'Unexpected arguments: x, --a=…, y, z',
  );
});

it('keeps the comma after a masked short flag', () => {
  expect(redactFlagValues('Nonexistent flags: -kAAA, -y', [])).toBe('Nonexistent flags: -k…, -y');
});

it('treats help\'s "Command X not found." as echoing argv', () => {
  expect(echoesArgv(new Error('Command sessions:list: --api-key AAA not found.'))).toBe(true);
});

it('treats "command X not found" as echoing argv even with a line break in X', () => {
  expect(echoesArgv(new Error('command --api-key=AAA\r not found'))).toBe(true);
});

it('masks long repeated flag-like runs quickly', () => {
  const started = performance.now();
  redactFlagValues(`Nonexistent flag: ${'-a,'.repeat(40_000)} ${'[1m-'.repeat(40_000)}`, []);
  expect(performance.now() - started).toBeLessThan(1000);
});

it('masks a long run of dashes quickly', () => {
  const started = performance.now();
  redactFlagValues(`Nonexistent flag: ${'-'.repeat(100_000)}`, []);
  expect(performance.now() - started).toBeLessThan(1000);
});

describe('errorJsonOf', () => {
  it("never rewrites a command's own message", () => {
    const error = new Errors.CLIError('Pass --since=2024-01-01, see -h', { exit: 2 });
    expect(errorJsonOf(error).error.message).toBe('Pass --since=2024-01-01, see -h');
  });

  it('redacts an error that echoes the command line', () => {
    const error = Object.assign(new Errors.CLIError('Nonexistent flag: --apikey=na1.AAA'), {
      parse: {},
    });
    expect(errorJsonOf(error).error.message).toBe('Nonexistent flag: --apikey=…');
  });
});

describe('BaseCommand.parse', () => {
  class Scratch extends BaseCommand {
    static override flags = {
      since: Flags.string({
        parse: async () => {
          throw new Errors.CLIError('Use --since=7d or a date');
        },
      }),
    };
    async run(): Promise<void> {
      await this.parse(Scratch);
    }
  }

  it("keeps a flag parser's own message and makes it a usage error", async () => {
    const config = await Config.load(import.meta.url);
    const error = await new Scratch(['--since', 'x'], config).run().catch(caught => caught);
    expect(error.message).toContain('Use --since=7d or a date');
    expect(error.oclif.exit).toBe(2);
  });

  it('hides a mistyped flag value', async () => {
    const config = await Config.load(import.meta.url);
    const error = await new Scratch(['--apikey=na1.AAA'], config).run().catch(caught => caught);
    expect(error.message).not.toContain('AAA');
    expect(error.oclif.exit).toBe(2);
  });
});

describe('BaseCommand.parse with a required argument', () => {
  class Scratch extends BaseCommand {
    static override args = {
      range: Args.string({ required: true, description: 'Time range such as --since=7d' }),
    };
    async run(): Promise<void> {
      await this.parse(Scratch);
    }
  }

  it("keeps the argument's own description when it is missing", async () => {
    const config = await Config.load(import.meta.url);
    const error = await new Scratch([], config).run().catch(caught => caught);
    expect(error.message).toContain('Time range such as --since=7d');
    expect(error.oclif.exit).toBe(2);
  });
});
