import { printable } from './output.ts';
import { displayWidth } from './style.ts';

export interface Column<Row> {
  header: string;
  value: (row: Row) => string | number | boolean | undefined;
  /** Colors a cell. It gets the cleaned text and skips empty cells. Padding ignores the color codes it adds. */
  style?: (text: string, row: Row) => string;
}

/** A plain text table for people at a terminal. JSON output never uses it. */
export function formatTable<Row>(rows: readonly Row[], columns: readonly Column<Row>[]): string {
  // Server text can hold line breaks and control codes, which would break the columns.
  // Clean first, then style. `printable` still keeps color codes from server text.
  const cells = rows.map(row =>
    columns.map(column => {
      const text = printable(String(column.value(row) ?? ''));
      return column.style && text ? column.style(text, row) : text;
    }),
  );
  const widths = columns.map((column, index) =>
    Math.max(displayWidth(column.header), ...cells.map(line => displayWidth(line[index] ?? ''))),
  );
  const render = (line: string[]) =>
    line
      .map(
        (cell, index) => cell + ' '.repeat(Math.max(0, (widths[index] ?? 0) - displayWidth(cell))),
      )
      .join('  ')
      .trimEnd();
  return [render(columns.map(column => column.header)), ...cells.map(render)].join('\n');
}
