// The sections `rex do projects show=` can return, each fetched on its own so a
// failure in one is reported beside the others' data.

import { dirname } from "node:path";
import { z } from "zod";
import { parseRemote } from "#forges";
import { messageOf, output } from "#rex-project/exec";
import type { Exec } from "#rex-project/exec";
import { canonical } from "#rex-project/records";
import type { Location, Project, Repo, Source } from "#rex-project/records";
import type { Json } from "#json";

export interface SectionError {
  target: string;
  message: string;
}

export interface Section<T> {
  data: T;
  errors: SectionError[];
}

/** Run one query per target in parallel. A failed target becomes an error entry beside the others' data. */
export async function gather<T, R>(
  targets: readonly T[],
  label: (target: T) => string,
  query: (target: T) => Promise<R[]>,
): Promise<Section<R[]>> {
  const settled = await Promise.allSettled(targets.map(query));
  const data: R[] = [];
  const errors: SectionError[] = [];
  for (const [index, result] of settled.entries()) {
    if (result.status === "fulfilled") {
      data.push(...result.value);
    } else {
      errors.push({ target: label(targets[index]), message: messageOf(result.reason) });
    }
  }
  return { data, errors };
}

function json(text: string): Json {
  return JSON.parse(text);
}

export async function locate(exec: Exec, dir: string): Promise<Location> {
  const at = canonical(dir);
  try {
    const common = await output(exec, ["git", "-C", at, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const root = dirname(common.trim());
    const remote = await exec(["git", "-C", root, "remote", "get-url", "origin"]);
    const slug = remote.code === 0 ? parseRemote(remote.stdout)?.slug : undefined;
    return { dir: at, root, ...(slug === undefined ? null : { slug }) };
  } catch {
    return { dir: at };
  }
}

/** Fill in the forge slug of each repo named by path, from its origin. */
export async function resolveRepos(exec: Exec, repos: readonly Repo[]): Promise<Repo[]> {
  return Promise.all(
    repos.map(async (repo) => {
      if (repo.slug !== undefined || repo.path === undefined) {
        return repo;
      }
      const remote = await exec(["git", "-C", repo.path, "remote", "get-url", "origin"]).catch(() => undefined);
      const parsed = remote?.code === 0 ? parseRemote(remote.stdout) : undefined;
      return parsed === undefined ? repo : { ...repo, slug: parsed.slug, host: parsed.host };
    }),
  );
}

const SessionList = z.object({ sessions: z.array(z.object({ session_id: z.string(), label: z.string() })) });
const WindowList = z.object({
  windows: z.array(z.object({ window_id: z.string(), label: z.string().optional() })).default([]),
});

export interface LiveSession {
  id: string;
  label: string;
  tabs: { id: string; label?: string }[];
}

export async function liveSessions(exec: Exec): Promise<{ id: string; label: string }[]> {
  const { sessions } = SessionList.parse(json(await output(exec, ["rex", "ls", "--json"])));
  return sessions.map((s) => ({ id: s.session_id, label: s.label }));
}

export async function sessionTabs(exec: Exec, id: string): Promise<LiveSession["tabs"]> {
  const { windows } = WindowList.parse(json(await output(exec, ["rex", "window", "list", "-s", id, "--json"])));
  return windows.map((w) => ({ id: w.window_id, ...(w.label === undefined ? null : { label: w.label }) }));
}

/** The live Rex session labeled with the project's name, or null when none is running. */
export async function sessionSection(exec: Exec, project: Project): Promise<Section<LiveSession | null>> {
  try {
    const live = (await liveSessions(exec)).find((s) => s.label === project.name);
    if (live === undefined) {
      return { data: null, errors: [] };
    }
    return { data: { ...live, tabs: await sessionTabs(exec, live.id) }, errors: [] };
  } catch (error) {
    return { data: null, errors: [{ target: "rex", message: messageOf(error) }] };
  }
}

const WtList = z.object({
  items: z.array(
    z.object({
      branch: z.string().nullish(),
      worktree: z.object({ path: z.string(), main: z.boolean().optional() }).nullish(),
    }),
  ),
});

export interface Worktree {
  repo: string;
  branch: string | null;
  path: string;
  main: boolean;
}

export function worktreesSection(exec: Exec, repos: readonly Repo[]): Promise<Section<Worktree[]>> {
  return gather(repos, (repo) => repo.ref, async (repo) => {
    if (repo.path === undefined) {
      throw new Error("no local checkout");
    }
    const out = await output(exec, ["wt", "-C", repo.path, "list", "--format=json", "--minimal"]);
    return WtList.parse(json(out)).items.flatMap((item) =>
      item.worktree == null
        ? []
        : [{ repo: repo.ref, branch: item.branch ?? null, path: item.worktree.path, main: item.worktree.main ?? false }],
    );
  });
}

export interface Request {
  repo: string;
  kind: "pr" | "mr";
  number: number;
  title: string;
  url: string;
  branch: string;
  author: string;
  draft: boolean;
}

const GhPr = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string(),
  headRefName: z.string(),
  author: z.object({ login: z.string() }).nullish(),
  isDraft: z.boolean().default(false),
});

const GlabMr = z.object({
  iid: z.number(),
  title: z.string(),
  web_url: z.string(),
  source_branch: z.string(),
  author: z.object({ username: z.string() }).nullish(),
  draft: z.boolean().default(false),
});

async function githubPrs(exec: Exec, repo: Repo, slug: string): Promise<Request[]> {
  const fields = "number,title,url,headRefName,author,isDraft";
  const out = await output(exec, ["gh", "pr", "list", "-R", slug, "--state", "open", "--limit", "50", "--json", fields]);
  return z.array(GhPr).parse(json(out)).map((pr) => ({
    repo: repo.ref,
    kind: "pr",
    number: pr.number,
    title: pr.title,
    url: pr.url,
    branch: pr.headRefName,
    author: pr.author?.login ?? "",
    draft: pr.isDraft,
  }));
}

async function gitlabMrs(exec: Exec, repo: Repo, slug: string): Promise<Request[]> {
  const project = repo.hostname === undefined ? slug : `${repo.hostname}/${slug}`;
  const out = await output(exec, ["glab", "mr", "list", "-R", project, "-F", "json", "-P", "50"]);
  return z.array(GlabMr).parse(json(out)).map((mr) => ({
    repo: repo.ref,
    kind: "mr",
    number: mr.iid,
    title: mr.title,
    url: mr.web_url,
    branch: mr.source_branch,
    author: mr.author?.username ?? "",
    draft: mr.draft,
  }));
}

export function requestsSection(exec: Exec, repos: readonly Repo[]): Promise<Section<Request[]>> {
  return gather(repos, (repo) => repo.ref, (repo) => {
    if (repo.slug === undefined) {
      throw new Error("no GitHub or GitLab origin");
    }
    return repo.host === "gitlab" ? gitlabMrs(exec, repo, repo.slug) : githubPrs(exec, repo, repo.slug);
  });
}

/** The source as provider, type, and container, like `linear:issue:ENG-1` or `gitlab:mine`. */
export function sourceKey(source: Source): string {
  return source.type === "mine" ? `${source.provider}:mine` : `${source.provider}:${source.type}:${source.id}`;
}

export function sourceLabel(source: Source): string {
  return source.name ?? sourceKey(source);
}

export { json };
