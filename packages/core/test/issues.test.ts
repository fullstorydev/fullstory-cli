import { describe, expect, it } from 'vitest';
import { ExitCode } from '../src/exit-codes.ts';
import { FullstoryError } from '../src/http.ts';
import { invalidSpec, restSpecError } from '../src/issues.ts';

describe('invalidSpec', () => {
  it('prints a problem listed twice once, in the order first seen', () => {
    const error = invalidSpec('segment', [
      { path: 'definition.filter.did[0].event', message: 'unknown event' },
      { path: 'definition.filter.user[0]', message: 'bad op' },
      { path: 'definition.filter.did[0].event', message: 'unknown event' },
    ]);
    expect(error.message).toBe(
      'Fullstory rejected the filter:\n  did[0].event: unknown event\n  user[0]: bad op',
    );
  });
});

describe('restSpecError', () => {
  it('prints a problem listed twice once', () => {
    const error = restSpecError(
      new FullstoryError('Bad request', {
        exitCode: ExitCode.InvalidSpec,
        status: 400,
        body: { description: 'view.type: unknown\nmeasure: missing\nview.type: unknown' },
      }),
    );
    expect(error).toMatchObject({
      message: 'Fullstory rejected the spec:\n  view.type: unknown\n  measure: missing',
    });
  });
});
