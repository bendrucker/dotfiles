// `column -t -s $'\t'`, except that an empty cell stays a blank column rather
// than shifting the rest of the row left, which is what BSD column does when it
// collapses adjacent delimiters. An agent with no name has an empty cell.
export function columnize(rows: string[][]): string[] {
  const escaped = rows.map((row) => row.map(escapeCell));
  const widths: number[] = [];
  for (const row of escaped) {
    for (const [index, cell] of row.entries()) {
      widths[index] = Math.max(widths[index] ?? 0, cell.length);
    }
  }
  return escaped.map((row) =>
    row
      .map((cell, index) => (index === row.length - 1 ? cell : cell.padEnd(widths[index] + 2)))
      .join("")
      .replace(/ +$/, ""),
  );
}

// One row is one line, and an agent names itself. jq's @tsv, which built these
// rows for the shell, escaped an embedded newline or tab rather than emitting
// it. Without that a name holding a newline splits its row across two lines: the
// dry-run table misaligns, and on the interactive path gum offers two entries,
// neither of which matches the label the selection is read back against, so the
// agent is silently never removed.
function escapeCell(cell: string): string {
  return cell
    .replaceAll('\\', String.raw`\\`)
    .replaceAll('\n', String.raw`\n`)
    .replaceAll('\r', String.raw`\r`)
    .replaceAll('	', String.raw`\t`);
}
