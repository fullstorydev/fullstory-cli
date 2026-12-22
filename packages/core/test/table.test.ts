import { describe, expect, it } from 'vitest';
import { displayWidth } from '../src/style.ts';
import { formatTable } from '../src/table.ts';

describe('formatTable', () => {
  const columns = [
    { header: 'ID', value: (row: { id: string; name?: string }) => row.id },
    { header: 'Name', value: (row: { id: string; name?: string }) => row.name },
  ];

  it('pads columns and trims the end of each line', () => {
    expect(formatTable([{ id: 'm1', name: 'Checkout' }, { id: 'm22' }], columns)).toBe(
      ['ID   Name', 'm1   Checkout', 'm22'].join('\n'),
    );
  });

  it('keeps each cell on one line, without control codes, before measuring', () => {
    const table = formatTable(
      [
        { id: 'm1', name: 'Line one\nLine two\t\u001b]0;x\u0007' },
        { id: 'm2', name: 'B' },
      ],
      columns,
    );
    expect(table).toBe(['ID  Name', 'm1  Line one Line two', 'm2  B'].join('\n'));
  });

  it('measures display width', () => {
    const table = formatTable(
      [
        { id: '😀', name: 'a' },
        { id: 'ab', name: 'b' },
      ],
      columns,
    );
    expect(table.split('\n')).toEqual(['ID  Name', '😀  a', 'ab  b']);
  });

  it('pads wide characters to two columns each', () => {
    const table = formatTable([{ id: '日本', name: 'a' }], columns);
    expect(table.split('\n')).toEqual(['ID    Name', '日本  a']);
  });

  it('pads as if a column style were not there', () => {
    const styled = [
      columns[0] as (typeof columns)[number],
      {
        ...columns[1],
        style: (text: string) => `\u001b[32m${text}\u001b[39m`,
      } as (typeof columns)[number],
    ];
    const table = formatTable(
      [
        { id: 'm1', name: 'ok' },
        { id: 'm22', name: 'b' },
      ],
      styled,
    );
    expect(table.split('\n')).toEqual([
      'ID   Name',
      'm1   \u001b[32mok\u001b[39m',
      'm22  \u001b[32mb\u001b[39m',
    ]);
  });

  it('styles the cleaned cell', () => {
    const seen: string[] = [];
    const styled = [
      {
        header: 'Name',
        value: (row: { name: string }) => row.name,
        style: (text: string) => {
          seen.push(text);
          return text;
        },
      },
    ];
    formatTable([{ name: 'a\nb' }], styled);
    expect(seen).toEqual(['a b']);
  });

  it('lines up columns when a server value carries color', () => {
    const lines = formatTable(
      [
        { id: 'm1', name: '\u001b[31mred\u001b[39m' },
        { id: 'm22', name: 'b' },
      ],
      columns,
    ).split('\n');
    const start = (line: string) => displayWidth(line.slice(0, line.search(/\S+$/)));
    expect(start(lines[1] as string)).toBe(start(lines[2] as string));
  });

  it('pads past server colors in any form printable keeps', () => {
    const table = formatTable(
      [
        { id: '\u001b[38:2::162:222:140mm1\u001b[39m', name: 'a' },
        { id: 'm22', name: 'b' },
      ],
      columns,
    );
    expect(table.split('\n')).toEqual([
      'ID   Name',
      '\u001b[38:2::162:222:140mm1\u001b[39m   a',
      'm22  b',
    ]);
  });

  it('skips the column style for empty cells', () => {
    const styled = [
      columns[0] as (typeof columns)[number],
      { ...columns[1], style: (text: string) => `* ${text}` } as (typeof columns)[number],
    ];
    expect(formatTable([{ id: 'm1' }, { id: 'm2', name: 'b' }], styled).split('\n')).toEqual([
      'ID  Name',
      'm1',
      'm2  * b',
    ]);
  });
});
