import { ux } from '@oclif/core';
import { isPersonAtTerminal, type OutputMode, type Terminal } from './output.ts';

/** Runs slow work with a progress line on stderr, only for a person at a terminal. */
export async function withProgress<T>(
  mode: OutputMode,
  terminal: Terminal,
  label: string,
  work: () => Promise<T>,
): Promise<T> {
  if (!isPersonAtTerminal(mode, terminal)) return work();
  ux.action.start(label, undefined, { stdout: false });
  try {
    const value = await work();
    ux.action.stop('done');
    return value;
  } catch (error) {
    // As BaseCommand stops a spinner on an error: a failed step never reads "done".
    ux.action.stop('!');
    throw error;
  }
}
