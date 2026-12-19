import { describe, expect, it } from 'vitest';
import { textInput } from '../src/input.ts';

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
