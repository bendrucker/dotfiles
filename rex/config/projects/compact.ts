// The data the `projects` action returns, small enough for an agent to read
// whole: empty and null fields dropped, wrappers flattened, paths under ~.

import { homedir } from "node:os";
import { sep } from "node:path";
import type { Project, Repo, Source } from "#rex-project/records";
import { sourceLabel } from "#rex-project/sections";
import type { SectionError } from "#rex-project/sections";
import type { AgentEntry, Details, Listed, Owner, Sections } from "./details";

type Value = string | number | boolean | Value[] | { [key: string]: Value };
type Loose = Value | null | undefined | Loose[] | { [key: string]: Loose };

/** Drop null, undefined, false, empty strings, empty arrays, and objects left empty. */
export function prune(value: Loose): Value | undefined {
  if (value === null || value === undefined || value === false || value === "") {
    return undefined;
  }
  if (Array.isArray(value)) {
    const items = value.flatMap((item) => {
      const kept = prune(item);
      return kept === undefined ? [] : [kept];
    });
    return items.length === 0 ? undefined : items;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value).flatMap(([key, item]) => {
      const kept = prune(item);
      return kept === undefined ? [] : [[key, kept] as const];
    });
    return entries.length === 0 ? undefined : Object.fromEntries(entries);
  }
  return value;
}

export function tilde(path: string, home: string = homedir()): string {
  return path === home || path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path;
}

/** A repo by its forge slug, else as written in the record. */
function repoName(repo: Repo): string {
  return repo.slug ?? repo.ref;
}

/** The name of the project repo a section row's `repo` ref points at. */
export function repoLabel(owner: Project, ref: string): string {
  const repo = owner.repos.find((r) => r.ref === ref);
  return repo === undefined ? ref : repoName(repo);
}

function sourceName(source: Source): string {
  return source.name === undefined ? sourceLabel(source) : `${source.name} (${source.provider}:${source.type}:${source.id})`;
}

function project(p: Project, home: string): Record<string, Loose> {
  return {
    name: p.name,
    description: p.description,
    path: p.path === undefined ? undefined : tilde(p.path, home),
    repos: p.repos.map(repoName),
    sources: p.sources.map(sourceName),
  };
}

export function sectionErrors(sections: Sections): string[] {
  return Object.entries(sections).flatMap(([name, section]: [string, { errors: SectionError[] } | undefined]) =>
    (section?.errors ?? []).map((e) => `${name}: ${e.target}: ${e.message}`),
  );
}

export function compactList(list: { projects: Listed[]; errors: string[] }, home: string = homedir()): Value | undefined {
  return prune({
    projects: list.projects.map(({ project: p, session }) => ({
      ...project(p, home),
      tabs: session?.tabs.map((t) => t.label ?? t.id),
    })),
    errors: list.errors,
  });
}

function agentPlace(pane: { session: string } | null, labels: Record<string, string>): string {
  if (pane === null) {
    return "background";
  }
  return labels[pane.session] ?? pane.session;
}

export interface Tab {
  id: string;
  label: string;
  agents: AgentEntry[];
}

/** The live session's tabs in Rex's order, each with the agents its panes show. */
export function tabsOf(details: Details): Tab[] | undefined {
  const live = details.sections.session?.data;
  if (live == null) {
    return undefined;
  }
  const agents = details.sections.agents?.data ?? [];
  return live.tabs.map((t) => ({
    id: t.id,
    label: t.label ?? t.id,
    agents: agents.filter((a) => a.pane?.session === live.id && a.pane.window === t.id),
  }));
}

/** Agents no listed tab shows: background sessions, and tabs of other Rex sessions. */
export function untabbed(details: Details): AgentEntry[] | undefined {
  const shown = new Set((tabsOf(details) ?? []).flatMap((t) => t.agents));
  return details.sections.agents?.data.filter((a) => !shown.has(a));
}

export function compactDetails(details: Details, home: string = homedir()): Value | undefined {
  const { sections } = details;
  const many = details.project.repos.length > 1;
  return prune({
    ...project(details.project, home),
    session: sections.session?.data == null
      ? undefined
      : {
          id: sections.session.data.id,
          tabs: tabsOf(details)?.map((t) => ({ label: t.label, agents: t.agents.map((a) => ({ name: a.name, status: a.status })) })),
        },
    worktrees: sections.worktrees?.data.map((w) => ({
      repo: many ? repoLabel(details.project, w.repo) : undefined,
      branch: w.branch,
      path: tilde(w.path, home),
      main: w.main,
    })),
    requests: sections.requests?.data.map((r) => ({
      title: r.title,
      url: r.url,
      branch: r.branch,
      author: r.author,
      draft: r.draft,
    })),
    sources: sections.sources?.data.map((i) => ({
      id: i.id,
      kind: i.kind,
      title: i.title,
      url: i.url,
      state: i.state,
      assignee: i.assignee,
    })),
    agents: untabbed(details)?.map((a) => ({
      name: a.name,
      id: a.id,
      status: a.status,
      session: agentPlace(a.pane, details.sessionLabels),
      cwd: tilde(a.cwd, home),
    })),
    errors: [...details.errors, ...sectionErrors(sections)],
  });
}

export function compactOwner(owner: Owner, home: string = homedir()): Value | undefined {
  return prune({ dir: tilde(owner.dir, home), project: owner.project?.name ?? null, match: owner.match ?? "none" });
}
