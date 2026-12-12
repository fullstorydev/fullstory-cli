export interface Column<Row> {
  header: string;
  value: (row: Row) => string | number | boolean | undefined;
}

/** A plain text table for people at a terminal. JSON output never uses it. */
export function formatTable<Row>(rows: readonly Row[], columns: readonly Column<Row>[]): string {
  const cells = rows.map(row => columns.map(column => String(column.value(row) ?? '')));
  const widths = columns.map((column, index) =>
    Math.max(column.header.length, ...cells.map(line => line[index]?.length ?? 0)),
  );
  const render = (line: string[]) =>
    line
      .map((cell, index) => cell.padEnd(widths[index] ?? 0))
      .join('  ')
      .trimEnd();
  return [render(columns.map(column => column.header)), ...cells.map(render)].join('\n');
}
