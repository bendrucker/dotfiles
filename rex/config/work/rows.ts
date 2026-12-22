// Board rows as the Work block draws them: each task with its key, source icon, and first agent already
// written out, so the Lua block only lays them out.

import type { Group } from "#rex-claude/sessions";
import { place, reachable } from "./board";
import type { Row } from "./board";
import { sourceIcon } from "./icons";
import type { IconSet } from "./icons";

export interface BoardRow {
  key: string;
  url: string;
  title: string;
  icon: string;
  status: Group | "none";
  /** The first agent's status, such as `needs input: permission`. */
  agent?: string;
  /** Where the first agent runs, such as `Work › api` or `background`. */
  where?: string;
  /** The agent Go brings up, when Rex can bring one up. */
  go?: string;
  views?: string[];
}

export function boardRows(rows: Row[], icons: IconSet): BoardRow[] {
  return rows.map((row) => {
    const agent = row.agents?.[0];
    const target = reachable(row);
    return {
      key: row.ref ?? row.id,
      url: row.url,
      title: row.title,
      icon: sourceIcon(row.provider, icons, row.icon),
      status: agent?.status ?? "none",
      ...(agent === undefined ? null : { agent: agent.detail ?? agent.status, where: place(agent) }),
      ...(target === undefined ? null : { go: target.id }),
      ...(row.views === undefined ? null : { views: row.views }),
    };
  });
}
