import { ExitCode } from '@fullstory/cli-core';
import { describe, expect, it } from 'vitest';
import { textInput, timeRangeFrom } from '../src/flags.ts';

describe('timeRangeFrom', () => {
  it('takes a preset', () => {
    expect(timeRangeFrom({ 'time-range': 'today' })).toEqual({ preset: 'today' });
  });

  it('takes a custom range', () => {
    expect(timeRangeFrom({ from: '2026-01-01', to: '2026-01-31' })).toEqual({
      from: '2026-01-01',
      to: '2026-01-31',
    });
    expect(timeRangeFrom({ from: '2024-02-29', to: '2024-02-29' })).toEqual({
      from: '2024-02-29',
      to: '2024-02-29',
    });
  });

  it('is undefined without a range', () => {
    expect(timeRangeFrom({})).toBeUndefined();
  });

  it.each([
    [{ to: '2026-01-05' }, 'to', 'from'],
    [{ from: '2026-01-01' }, 'from', 'to'],
  ])('exit 2 for %j, a side left blank, as if it were missing', (flags, given, missing) => {
    expect(() => timeRangeFrom(flags)).toThrow(
      expect.objectContaining({
        exitCode: ExitCode.Usage,
        message: `The following error occurred:\n  All of the following must be provided when using --${given}: --${missing}\nSee more help with --help`,
      }),
    );
  });

  it.each([['2026-1-31'], ['2026-01-31T00:00:00Z'], ['yesterday']])(
    'exit 2 for %s, which is not a date like 2026-01-31',
    date => {
      expect(() => timeRangeFrom({ from: date, to: '2026-02-01' })).toThrow(
        expect.objectContaining({
          exitCode: ExitCode.Usage,
          message: `${JSON.stringify(date)} is not a date like 2026-01-31.`,
        }),
      );
    },
  );

  it.each([['2026-02-31'], ['2026-02-29'], ['2026-13-01'], ['2026-00-10'], ['2026-04-31']])(
    'exit 2 for %s, which is not a day on the calendar',
    date => {
      expect(() => timeRangeFrom({ from: '2026-01-01', to: date })).toThrow(
        expect.objectContaining({
          exitCode: ExitCode.Usage,
          message: `${JSON.stringify(date)} is not a day on the calendar.`,
        }),
      );
    },
  );

  it('exit 2 when the range starts after it ends', () => {
    expect(() => timeRangeFrom({ from: '2026-02-02', to: '2026-02-01' })).toThrow(
      expect.objectContaining({
        exitCode: ExitCode.Usage,
        message: 'The range starts on "2026-02-02", after it ends on "2026-02-01".',
      }),
    );
  });
});

describe('textInput', () => {
  it('trims text and leaves blank text out, so it counts as missing', () => {
    expect(
      textInput({ question: '  checkouts  ', name: '   ', description: '', count: 3, on: true }),
    ).toEqual({ question: 'checkouts', count: 3, on: true });
  });

  it('trims every value of a repeated flag and drops blank ones', () => {
    expect(textInput({ segment: [' s1 ', '  ', 's2'] })).toEqual({ segment: ['s1', 's2'] });
    expect(textInput({ segment: ['  '] })).toEqual({});
  });
});
