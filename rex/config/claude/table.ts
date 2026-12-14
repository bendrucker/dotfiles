// The sessions as text for a person: an aligned table per status, the ones
// waiting on you first, fitted to the pane's width.

import { GROUPS } from "#rex-claude/sessions";
import type { Entry } from "./list";

const GAP = "  ";
const INDENT = "  ";

function truncate(text: string, width: number): string {
  if (Bun.stringWidth(text) <= width) {
    return text;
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

function pad(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - Bun.stringWidth(text)));
}

// The last column shrinks so each line fits the width.
function columns(rows: string[][], width: number): string[] {
  const widths = [0, 1, 2].map((i) => Math.max(0, ...rows.map((r) => Bun.stringWidth(r[i] ?? ""))));
  const room = Math.max(8, width - INDENT.length - widths.reduce((sum, w) => sum + w + GAP.length, 0));
  return rows.map((row) => INDENT + [...row.slice(0, 3).map((cell, i) => pad(cell, widths[i] ?? 0)), truncate(row[3] ?? "", room)].join(GAP).trimEnd());
}

function where(entry: Entry): string {
  if (entry.session === undefined) {
    return entry.kind;
  }
  return entry.tab === undefined ? entry.session : `${entry.session} › ${entry.tab}`;
}

export function table(sessions: Entry[], width: number, errors: string[] = []): string {
  const failed = errors.length === 0 ? "" : `Errors (${errors.length})\n${errors.map((e) => INDENT + e).join("\n")}\n`;
  if (sessions.length === 0) {
    return `No Claude sessions\n${failed}`;
  }
  const lines = GROUPS.flatMap((group) => {
    const rows = sessions.filter((s) => s.status === group).map((s) => [s.name ?? s.id, s.detail ?? s.status, where(s), s.cwd]);
    if (rows.length === 0) {
      return [];
    }
    return [`${group[0]?.toUpperCase()}${group.slice(1)} (${rows.length})`, ...columns(rows, width), ""];
  });
  return lines.join("\n") + failed;
}
