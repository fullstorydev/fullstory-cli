import { describe, expect, it } from 'vitest';
import { ExitCode } from '../src/exit-codes.ts';
import { FullstoryError } from '../src/http.ts';
import { findSaved, toolErrorText } from '../src/saved.ts';

const failing = (message: string) => async () => {
  throw new FullstoryError(message, { exitCode: ExitCode.Unexpected });
};

describe('findSaved', () => {
  it.each([
    'segment s9: NotFound',
    'segment not found',
    'segment "s9" not found',
    'unable to find segment "s9"',
    'rpc error: code = NotFound desc = unable to find segment "s9"',
  ])('says a missing segment is missing when the tool says %j', async message => {
    await expect(findSaved('segment', 's9', failing(message))).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
      message: 'No segment "s9" in this org.',
      hint: 'Find one with fullstory analytics segments list --search <name>.',
    });
  });

  it("says a missing metric is missing in the session tools' words", async () => {
    await expect(
      findSaved('metric', 'm9', failing('unable to find metric "m9"')),
    ).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
      message: 'No metric "m9" in this org.',
    });
  });

  it('keeps words about the other kind, or with more after them, as they are', async () => {
    for (const message of ['unable to find metric "s9"', 'unable to find segment "s9" today']) {
      await expect(findSaved('segment', 's9', failing(message))).rejects.toMatchObject({
        exitCode: ExitCode.Unexpected,
        message,
      });
    }
  });

  it('says so when the lookup finds nothing', async () => {
    await expect(findSaved('metric', 'm9', async () => undefined)).rejects.toMatchObject({
      exitCode: ExitCode.InvalidSpec,
    });
  });
});

describe('toolErrorText', () => {
  it('drops the gRPC prefix', () => {
    const error = new FullstoryError('rpc error: code = NotFound desc = gone', {
      exitCode: ExitCode.Unexpected,
    });
    expect(toolErrorText(error)).toBe('gone');
  });
});
