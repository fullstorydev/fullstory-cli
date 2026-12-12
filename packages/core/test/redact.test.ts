import { Errors } from '@oclif/core';
import { describe, expect, it } from 'vitest';
import { errorJsonOf, redactFlagValues } from '../src/base-command.ts';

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
  ])('hides the value in %s', (message, expected) => {
    expect(redactFlagValues(message)).toBe(expected);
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
    expect(redactFlagValues(message)).toBe(message);
  });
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
