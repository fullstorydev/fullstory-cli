import { ExitCode, FullstoryError, quoted, textOf } from '@fullstory/cli-core';
import { Flags } from '@oclif/core';
import type { TimeRange } from './capabilities/shared.ts';

/**
 * `saved`: compute overrides the saved range. `scope` ends each description, like ", for a question",
 * except the saved preset's.
 */
export function timeRangeFlags(
  presets: string[],
  options: { saved?: boolean; scope?: string } = {},
) {
  const scope = options.scope ?? '';
  return {
    'time-range': Flags.string({
      description: options.saved
        ? 'Time range preset, instead of the one saved with the metric.'
        : `Time range preset${scope}.`,
      options: presets,
      exclusive: ['from'],
    }),
    from: Flags.string({
      description: `Start date of a custom range${scope}, as YYYY-MM-DD in UTC. Needs --to.`,
      dependsOn: ['to'],
    }),
    to: Flags.string({
      description: `End date of a custom range${scope}, as YYYY-MM-DD in UTC. Needs --from.`,
      dependsOn: ['from'],
    }),
  };
}

const isoDate = /^(\d{4})-(\d{2})-(\d{2})$/;

export function timeRangeFrom(flags: {
  'time-range'?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
}): TimeRange | undefined {
  if (flags['time-range']) return { preset: flags['time-range'] };
  if (!flags.from && !flags.to) return undefined;
  // oclif counts a blank side as given, then the trim drops it. Fail with oclif's words for a missing one.
  if (!flags.from || !flags.to) {
    const [given, missing] = flags.from ? ['from', 'to'] : ['to', 'from'];
    throw new FullstoryError(
      `The following error occurred:\n  All of the following must be provided when using --${given}: --${missing}\nSee more help with --help`,
      { exitCode: ExitCode.Usage },
    );
  }
  const from = calendarDay(flags.from);
  const to = calendarDay(flags.to);
  if (from > to) {
    throw new FullstoryError(
      `The range starts on ${quoted(flags.from)}, after it ends on ${quoted(flags.to)}.`,
      { exitCode: ExitCode.Usage },
    );
  }
  return { from: flags.from, to: flags.to };
}

/** The day as a UTC timestamp. Rejects text that isn't a date and days that don't exist. */
function calendarDay(text: string): number {
  const match = isoDate.exec(text);
  if (!match) {
    throw new FullstoryError(`${quoted(text)} is not a date like 2026-01-31.`, {
      exitCode: ExitCode.Usage,
    });
  }
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const time = Date.UTC(year, month - 1, day);
  const date = new Date(time);
  // Date.UTC rolls 2026-02-31 over to March, so a day that doesn't exist comes back changed.
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new FullstoryError(`${quoted(text)} is not a day on the calendar.`, {
      exitCode: ExitCode.Usage,
    });
  }
  return time;
}

/**
 * Each text value trimmed, and blank ones left out, so blank input counts as missing. Lists of
 * text, from a flag you can repeat, lose their blank items. Other values stay as they are.
 */
export function textInput<T extends Record<string, unknown>>(values: T): T {
  const entries = Object.entries(values).flatMap(([key, value]): Array<[string, unknown]> => {
    if (typeof value === 'string') {
      const text = textOf(value);
      return text === undefined ? [] : [[key, text]];
    }
    if (Array.isArray(value) && value.every(item => typeof item === 'string')) {
      const texts = value.map(textOf).filter(text => text !== undefined);
      return texts.length === 0 ? [] : [[key, texts]];
    }
    return [[key, value]];
  });
  return Object.fromEntries(entries) as T;
}

export const listFlags = {
  search: Flags.string({ description: 'Regular expression matched against the name.' }),
  mine: Flags.boolean({ description: 'Only the ones you created.' }),
  limit: Flags.integer({
    description: 'How many to return, up to 25.',
    min: 1,
    max: 25,
    default: 10,
  }),
  offset: Flags.integer({ description: 'How many matches to skip.', min: 0 }),
};
