import { ExitCode, FullstoryError } from '@fullstory/cli-core';
import { Flags } from '@oclif/core';
import type { TimeRange } from './capabilities/shared.ts';

export function timeRangeFlags(
  presets: string[],
  description = 'Time range preset, instead of the one saved with the metric.',
) {
  return {
    'time-range': Flags.string({
      description,
      options: presets,
      exclusive: ['from'],
    }),
    from: Flags.string({
      description: 'Start date of a custom range, as YYYY-MM-DD. Needs --to.',
      dependsOn: ['to'],
    }),
    to: Flags.string({
      description: 'End date of a custom range, as YYYY-MM-DD. Needs --from.',
      dependsOn: ['from'],
    }),
  };
}

const isoDate = /^\d{4}-\d{2}-\d{2}$/;

export function timeRangeFrom(flags: {
  'time-range'?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
}): TimeRange | undefined {
  if (flags['time-range']) return { preset: flags['time-range'] };
  if (!flags.from || !flags.to) return undefined;
  for (const date of [flags.from, flags.to]) {
    if (!isoDate.test(date)) {
      throw new FullstoryError(`"${date}" is not a date like 2026-01-31.`, {
        exitCode: ExitCode.Usage,
      });
    }
  }
  return { from: flags.from, to: flags.to };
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
