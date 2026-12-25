// Forge hosts and GitLab merge request parsing for claude-prune-agents.
import { isJsonObject } from "#json";


export type Host = "github" | "gitlab";

export interface Repo {
  host: Host;
  slug: string;
}

export interface MrRef {
  slug: string;
  number: string;
}


const MR_URL = /gitlab\.com\/((?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]+)\/-\/merge_requests\/([0-9]+)/g;
// An optional project path, then !<n>: "!7", "api!7", or "group/api!7".
const MR_REF = /(?<![\w./-])((?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+)?!([0-9]+)/g;

// GitLab's #<n> is an issue, so only !<n> refs count. A project name without a
// path refers to a sibling project in the agent's own group, as GitLab resolves it.
export function summaryMrRefs(summary: string, slug: string): MrRef[] {
  const refs: MrRef[] = [];
  for (const match of summary.matchAll(MR_URL)) {
    refs.push({ slug: match[1], number: match[2] });
  }
  for (const match of summary.matchAll(MR_REF)) {
    const project = match[1] ?? "";
    const target = project.includes("/") ? project : siblingSlug(slug, project);
    if (target !== "") {
      refs.push({ slug: target, number: match[2] });
    }
  }
  return refs;
}

function siblingSlug(slug: string, project: string): string {
  if (slug === "" || project === "") {
    return slug;
  }
  const group = slug.slice(0, slug.lastIndexOf("/"));
  return group === "" ? "" : `${group}/${project}`;
}

// GitLab's merge request states, in the vocabulary classifyAgent reads. A locked
// MR is mid-merge and still counts as open.
const GITLAB_STATES: Record<string, string> = {
  opened: "OPEN",
  locked: "OPEN",
  merged: "MERGED",
  closed: "CLOSED",
};

export function gitlabState(state: unknown): string {
  if (typeof state !== "string") {
    return "";
  }
  return GITLAB_STATES[state] ?? state.toUpperCase();
}

// `glab mr list -F json` as the "<number>\t<state>\t<head>" rows the branch query
// yields, or undefined when the output is not a list of MRs.
export function mrRows(text: string): string | undefined {
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!Array.isArray(payload)) {
    return undefined;
  }
  const rows: string[] = [];
  for (const mr of payload) {
    if (!isJsonObject(mr) || typeof mr.iid !== "number") {
      continue;
    }
    const head = typeof mr.sha === "string" ? `\t${mr.sha}` : "";
    rows.push(`${mr.iid}\t${gitlabState(mr.state)}${head}\n`);
  }
  return rows.join("");
}

// The host and project path an origin URL names, in scp or URL form.
export function parseRemote(url: string): Repo | undefined {
  const match =
    /^[\w.-]+@([^:/]+):(.+?)(?:\.git)?\/?$/.exec(url.trim()) ??
    /^[a-z+]+:\/\/(?:[^@/]+@)?([^/:]+)(?::[0-9]+)?\/(.+?)(?:\.git)?\/?$/.exec(url.trim());
  if (!match) {
    return undefined;
  }
  const [, hostname, slug] = match;
  if (hostname === "github.com") {
    return { host: "github", slug };
  }
  if (hostname.includes("gitlab")) {
    return { host: "gitlab", slug };
  }
  return undefined;
}

// GitHub repos are always owner/repo, so a deeper project path is a GitLab
// subgroup.
export function slugHost(slug: string): Host {
  return slug.split("/").length > 2 ? "gitlab" : "github";
}
