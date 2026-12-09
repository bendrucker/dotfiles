import { homedir } from "node:os";
import { sep } from "node:path";
import type { Project } from "#rex-project/records";

export interface Live {
  id: string;
  label: string;
  tabs: number;
}

export interface Attention {
  agents: number;
  waiting: number;
  prs: number;
  mrs: number;
}

export interface Entry {
  name: string;
  project?: Project;
  live?: Live;
  attention?: Attention;
}

export const DESIGNS = ["summary", "attention", "status"] as const;
export type Design = (typeof DESIGNS)[number];

/** A rex.ui.pick item, plus what the action needs to open the project. */
export interface Row {
  id: string;
  title: string;
  subtitle?: string;
  detail?: string;
  icon: "terminal" | "folder" | "person";
  label: string;
  session?: string;
  cwd?: string;
}

/** Live sessions in Rex's order, each joined to its record, then declared projects with no session. */
export function entries(projects: readonly Project[], live: readonly Live[]): Entry[] {
  const running = live.map((session) => {
    const project = projects.find((p) => p.name === session.label);
    return { name: session.label, live: session, ...(project === undefined ? {} : { project }) };
  });
  const idle = projects
    .filter((p) => !live.some((s) => s.label === p.name))
    .toSorted((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.name.localeCompare(b.name))
    .map((project) => ({ name: project.name, project }));
  return [...running, ...idle];
}

/** The directory a new session's first tab opens in. */
export function startDir(project: Project | undefined): string | undefined {
  return project?.path ?? project?.repos.find((r) => r.path !== undefined)?.path;
}

function tilde(path: string, home: string): string {
  return path === home || path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function about(entry: Entry, home: string): string {
  if (entry.project === undefined) return "No project record";
  const dir = startDir(entry.project);
  return entry.project.description ?? (dir === undefined ? "" : tilde(dir, home));
}

function tabs(entry: Entry): string {
  return entry.live === undefined ? "Not running" : plural(entry.live.tabs, "tab");
}

function signals(attention: Attention | undefined): string[] {
  if (attention === undefined) return [];
  return [
    ...(attention.waiting > 0 ? [`${attention.waiting} waiting`] : []),
    ...(attention.prs > 0 ? [plural(attention.prs, "PR")] : []),
    ...(attention.mrs > 0 ? [plural(attention.mrs, "MR")] : []),
  ];
}

function icon(entry: Entry, design: Design): Row["icon"] {
  if (design !== "summary" && (entry.attention?.waiting ?? 0) > 0) return "person";
  return entry.live === undefined ? "folder" : "terminal";
}

function texts(entry: Entry, design: Design, home: string): Pick<Row, "subtitle" | "detail"> {
  if (design === "summary") return { subtitle: about(entry, home), detail: tabs(entry) };
  const found = signals(entry.attention);
  if (design === "attention") return { subtitle: about(entry, home), detail: found.length > 0 ? found.join(" · ") : tabs(entry) };
  const agents = entry.attention?.agents ?? 0;
  const facts = [tabs(entry), ...(agents > 0 ? [plural(agents, "agent")] : []), ...found];
  return { subtitle: facts.join(" · ") };
}

export function rows(list: readonly Entry[], design: Design, home: string = homedir()): Row[] {
  const ordered = design === "summary"
    ? list
    : list.toSorted((a, b) => Number((b.attention?.waiting ?? 0) > 0) - Number((a.attention?.waiting ?? 0) > 0));
  return ordered.map((entry) => {
    const cwd = startDir(entry.project);
    const { subtitle, detail } = texts(entry, design, home);
    return {
      id: entry.live?.id ?? `project:${entry.name}`,
      title: entry.name,
      ...(subtitle ? { subtitle } : {}),
      ...(detail ? { detail } : {}),
      icon: icon(entry, design),
      label: entry.name,
      ...(entry.live === undefined ? {} : { session: entry.live.id }),
      ...(cwd === undefined ? {} : { cwd }),
    };
  });
}

/** An agent placed by the Rex session showing it, else by the project its directory belongs to. */
export interface PlacedAgent {
  group: string;
  home?: string;
}

export function tally(agents: readonly PlacedAgent[]): Map<string, Pick<Attention, "agents" | "waiting">> {
  const counts = new Map<string, Pick<Attention, "agents" | "waiting">>();
  for (const agent of agents) {
    if (agent.home === undefined || agent.group === "done") continue;
    const count = counts.get(agent.home) ?? { agents: 0, waiting: 0 };
    count.agents += 1;
    if (agent.group === "waiting") count.waiting += 1;
    counts.set(agent.home, count);
  }
  return counts;
}
