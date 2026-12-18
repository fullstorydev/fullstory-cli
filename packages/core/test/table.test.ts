import { describe, expect, it } from 'vitest';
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

  it('counts characters, not UTF-16 units', () => {
    const table = formatTable(
      [
        { id: '😀', name: 'a' },
        { id: 'ab', name: 'b' },
      ],
      columns,
    );
    expect(table.split('\n')).toEqual(['ID  Name', '😀   a', 'ab  b']);
  });
});
