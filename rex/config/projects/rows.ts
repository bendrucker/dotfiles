import { homedir } from "node:os";
import { sep } from "node:path";
import type { Project } from "#rex-project/records";

export interface Live {
  id: string;
  label: string;
  tabs: number;
}

export interface Entry {
  name: string;
  project?: Project;
  live?: Live;
}

/** A rex.ui.pick item, plus what the action needs to open the project. */
export interface Row {
  id: string;
  title: string;
  subtitle?: string;
  detail?: string;
  icon: "terminal" | "folder";
  label: string;
  session?: string;
  cwd?: string;
}

/** Live sessions in Rex's order, each joined to its record, then declared projects with no session. */
export function entries(projects: readonly Project[], live: readonly Live[]): Entry[] {
  const running = live.map((session) => {
    const project = projects.find((p) => p.name === session.label);
    return { name: session.label, live: session, ...(project === undefined ? null : { project }) };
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
  if (entry.project === undefined) {
    return "No project record";
  }
  const dir = startDir(entry.project);
  return entry.project.description ?? (dir === undefined ? "" : tilde(dir, home));
}

function tabs(entry: Entry): string {
  return entry.live === undefined ? "Not running" : plural(entry.live.tabs, "tab");
}

export function rows(list: readonly Entry[], home: string = homedir()): Row[] {
  return list.map((entry) => {
    const cwd = startDir(entry.project);
    const subtitle = about(entry, home);
    return {
      id: entry.live?.id ?? `project:${entry.name}`,
      title: entry.name,
      ...(subtitle ? { subtitle } : null),
      detail: tabs(entry),
      icon: entry.live === undefined ? "folder" : "terminal",
      label: entry.name,
      ...(entry.live === undefined ? null : { session: entry.live.id }),
      ...(cwd === undefined ? null : { cwd }),
    };
  });
}
