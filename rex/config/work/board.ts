// Tasks from every project's sources, each joined to the Claude sessions working on it.

import { GROUPS, showsAgent, statusOf } from "#rex-claude/sessions";
import type { Agent, Group, Pane } from "#rex-claude/sessions";
import type { Item } from "#rex-project/sources";

export interface Task extends Item {
  project: string;
}

export interface Checkout {
  slug?: string;
  branch?: string;
}

export type Link = "ledger" | "branch" | "key";

export type Where = "pane" | "background" | "elsewhere";

export interface Worker {
  id: string;
  name?: string;
  status: Group;
  detail?: string;
  where: Where;
  link: Link;
  session?: string;
  tab?: string;
  block?: string;
}

export interface Row extends Task {
  agents?: Worker[];
}

export type Ledger = Record<string, string>;

/** The ledger key a claim writes, `claude:<session id>`, which survives a closed pane or a server restart. */
export function agentKey(agent: Agent): string {
  return `claude:${agent.sessionId ?? agent.id ?? agent.name ?? ""}`;
}

/** Every key the ledger may hold for an agent: a claim's session id, and a dispatch's background id or name. */
export function agentKeys(agent: Agent): string[] {
  return [agent.sessionId, agent.id, agent.name].filter((id) => id !== undefined && id !== "").map((id) => `claude:${id}`);
}

const DEFAULT_BRANCHES = new Set(["main", "master", "trunk", "develop"]);

// A Linear key appears in a branch as a whole word, like eng-123 in ben/eng-123-fix.
function namesKey(branch: string, key: string): boolean {
  const escaped = key.toLowerCase().replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  return new RegExp(`(^|[^a-z0-9])${escaped}($|[^0-9])`).test(branch.toLowerCase());
}

// The session id comes first, so a claim wins over a background dispatch keyed by the `claude --bg` id.
function ledgerTask(agent: Agent, ledger: Ledger): string | undefined {
  const ids = [agent.sessionId, agent.id, agent.name].filter((id) => id !== undefined && id !== "");
  return ids.map((id) => ledger[`claude:${id}`]).find((url) => url !== undefined);
}

export function linkOf(task: Task, agent: Agent, checkout: Checkout, ledger: Ledger): Link | undefined {
  if (ledgerTask(agent, ledger) === task.url) {
    return "ledger";
  }
  const { slug, branch } = checkout;
  if (branch === undefined || DEFAULT_BRANCHES.has(branch)) {
    return undefined;
  }
  if (task.branch === branch && task.repo !== undefined && task.repo === slug) {
    return "branch";
  }
  if (task.provider === "linear" && namesKey(branch, task.id)) {
    return "key";
  }
  return undefined;
}

function worker(agent: Agent, link: Link, panes: Pane[]): Worker {
  const { group, text } = statusOf(agent);
  const pane = panes.find((p) => showsAgent(p, agent));
  let where: Where = "elsewhere";
  if (pane !== undefined) {
    where = "pane";
  } else if (agent.kind === "background") {
    where = "background";
  }
  return {
    id: agent.id ?? agent.sessionId ?? agent.name ?? "",
    ...(agent.name === undefined ? null : { name: agent.name }),
    status: group,
    ...(text === group ? null : { detail: text }),
    where,
    link,
    ...(pane === undefined ? null : { session: pane.label, block: pane.block, ...(pane.tab === undefined ? null : { tab: pane.tab }) }),
  };
}

/** The row's first agent that Rex can bring up: one in a pane, or a background session to attach. */
export function reachable(row: Row): Worker | undefined {
  return row.agents?.find((agent) => agent.where !== "elsewhere");
}

function rank(row: Row): number {
  const best = Math.min(...(row.agents ?? []).map((a) => GROUPS.indexOf(a.status)));
  return Number.isFinite(best) ? best : GROUPS.length;
}

// One task per URL, taken from the first source to list it, carrying the views of every source that does.
function merged(tasks: Task[]): Omit<Row, "agents">[] {
  const byUrl = new Map<string, Omit<Row, "agents">>();
  for (const task of tasks) {
    const row = byUrl.get(task.url);
    if (row === undefined) {
      byUrl.set(task.url, task);
      continue;
    }
    const views = [...new Set([...(row.views ?? []), ...(task.views ?? [])])];
    byUrl.set(task.url, views.length === 0 ? row : { ...row, views });
  }
  return [...byUrl.values()];
}

/** One row per task, first by URL, with tasks whose agents need you first and unworked tasks last in source order. */
export function board(tasks: Task[], agents: Agent[], checkouts: Map<Agent, Checkout>, panes: Pane[], ledger: Ledger): Row[] {
  const rows = merged(tasks).map((task): Row => {
    const workers = agents.flatMap((agent) => {
      const link = linkOf(task, agent, checkouts.get(agent) ?? {}, ledger);
      return link === undefined ? [] : [worker(agent, link, panes)];
    });
    workers.sort((a, b) => GROUPS.indexOf(a.status) - GROUPS.indexOf(b.status));
    return workers.length === 0 ? task : { ...task, agents: workers };
  });
  return rows.toSorted((a, b) => rank(a) - rank(b));
}

export function findTask<T extends Task>(rows: T[], query: string): T | undefined {
  const wanted = query.toLowerCase();
  return rows.find((row) => row.url === query || row.id.toLowerCase() === wanted);
}

const ICONS: Record<Group, string> = {
  waiting: "person",
  working: "terminal",
  failed: "tag",
  idle: "clock",
  done: "star",
};

function icon(row: Row): string {
  const agent = row.agents?.[0];
  if (agent !== undefined) {
    return ICONS[agent.status];
  }
  return row.kind === "issue" || row.kind === "project" ? "document" : "branch";
}

export function place(agent: Worker): string {
  if (agent.where === "pane") {
    return agent.tab === undefined ? (agent.session ?? "pane") : `${agent.session} › ${agent.tab}`;
  }
  return agent.where === "background" ? "background" : "outside Rex";
}

// agent is the id Go brings up, so going needs no second load.
export interface PickItem {
  id: string;
  title: string;
  subtitle: string;
  detail?: string;
  icon: string;
  url: string;
  agent?: string;
  /** The project repos a new agent could start in, for a task without a repo of its own. */
  repos?: string[];
}

// A field every row shares tells the person nothing, so the subtitle leaves it out.
function varies(rows: Row[], field: (row: Row) => string | undefined): boolean {
  return new Set(rows.map(field)).size > 1;
}

export function pickItems(rows: Row[]): PickItem[] {
  const project = varies(rows, (row) => row.project);
  const state = varies(rows, (row) => row.state);
  return rows.map((row) => {
    const agent = row.agents?.[0];
    const target = reachable(row);
    return {
      id: row.url,
      title: row.title,
      subtitle: [row.ref ?? row.id, project ? row.project : undefined, state ? row.state : undefined].filter((part) => part !== undefined && part !== "").join(" · "),
      ...(agent === undefined ? null : { detail: `${agent.detail ?? agent.status} · ${place(agent)}` }),
      icon: icon(row),
      url: row.url,
      ...(target === undefined ? null : { agent: target.id }),
    };
  });
}
