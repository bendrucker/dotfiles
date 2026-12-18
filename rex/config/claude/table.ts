// The sessions as text for a person: an aligned table per status, the ones
// waiting on you first, fitted to the pane's width.

import { columns } from "#cells";
import { GROUPS } from "#rex-claude/sessions";
import type { Entry } from "./list";

const INDENT = "  ";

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
    return [`${group[0]?.toUpperCase()}${group.slice(1)} (${rows.length})`, ...columns(rows, width, 3), ""];
  });
  return lines.join("\n") + failed;
}
