// Fitting text cells to a terminal's width: cut one with an ellipsis, pad one
// out, and align rows into indented columns.

const GAP = "  ";
const INDENT = "  ";

export function truncate(text: string, width: number): string {
  if (Bun.stringWidth(text) <= width) {
    return text;
  }
  if (width <= 1) {
    return "…".slice(0, width);
  }
  let out = "";
  for (const char of text) {
    if (Bun.stringWidth(out + char) > width - 1) {
      break;
    }
    out += char;
  }
  return `${out}…`;
}

export function pad(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - Bun.stringWidth(text)));
}

/** Align rows into columns, shrinking the `flex` column so each line fits `width`. */
export function columns(rows: readonly string[][], width: number, flex: number): string[] {
  const count = Math.max(0, ...rows.map((r) => r.length));
  const widths = Array.from({ length: count }, (_, i) => Math.max(0, ...rows.map((r) => Bun.stringWidth(r[i] ?? ""))));
  let fixed = GAP.length * (count - 1) + INDENT.length;
  for (const [i, w] of widths.entries()) {
    if (i !== flex) {
      fixed += w;
    }
  }
  widths[flex] = Math.max(8, Math.min(widths[flex] ?? 0, width - fixed));
  return rows.map((row) => {
    const cells = row.map((cell, i) => (i === flex ? truncate(cell, widths[i]) : cell));
    const last = cells.length - 1;
    return INDENT + cells.map((cell, i) => (i === last ? cell : pad(cell, widths[i]))).join(GAP).trimEnd();
  });
}
