import { textOf } from './http.ts';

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
