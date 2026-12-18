import { describe, expect, it } from 'vitest';
import { asNumber } from '../src/values.ts';

describe('asNumber', () => {
  it.each([
    [12, 12],
    ['12.5', 12.5],
    [' 3 ', 3],
    ['', undefined],
    ['  ', undefined],
    ['abc', undefined],
    [Number.NaN, undefined],
    [null, undefined],
  ])('reads %j as %j', (value, expected) => {
    expect(asNumber(value)).toBe(expected);
  });
});
