import { printable } from './output.ts';

export interface Column<Row> {
  header: string;
  value: (row: Row) => string | number | boolean | undefined;
}

/** A plain text table for people at a terminal. JSON output never uses it. */
export function formatTable<Row>(rows: readonly Row[], columns: readonly Column<Row>[]): string {
  // Server text can hold line breaks and control codes, which would break the columns.
  const cells = rows.map(row => columns.map(column => printable(String(column.value(row) ?? ''))));
  const widths = columns.map((column, index) =>
    Math.max(width(column.header), ...cells.map(line => width(line[index] ?? ''))),
  );
  const render = (line: string[]) =>
    line
      .map((cell, index) => cell + ' '.repeat(Math.max(0, (widths[index] ?? 0) - width(cell))))
      .join('  ')
      .trimEnd();
  return [render(columns.map(column => column.header)), ...cells.map(render)].join('\n');
}

/** Characters, not UTF-16 units. Wide characters still take two columns. */
function width(text: string): number {
  return [...text].length;
}
