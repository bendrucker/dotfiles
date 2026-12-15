// Project records: the `[[session]]` tables in ~/.config/rex/sessions.toml.

import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { z } from "zod";
import { slugHost } from "#forges";
import type { Host } from "#forges";

// A `mine` source lists what is assigned to, authored by, or awaiting review
// from the signed-in user, so it names no container.
const Linear = z.discriminatedUnion("type", [
  z.object({
    provider: z.literal("linear"),
    type: z.enum(["project", "issue", "team", "view"]),
    id: z.string().min(1),
    workspace: z.string().min(1).optional(),
    name: z.string().optional(),
  }),
  z.object({
    provider: z.literal("linear"),
    type: z.literal("mine"),
    workspace: z.string().min(1).optional(),
    name: z.string().optional(),
  }),
]);

const Gitlab = z.discriminatedUnion("type", [
  z.object({
    provider: z.literal("gitlab"),
    type: z.enum(["project", "group"]),
    id: z.string().min(1),
    name: z.string().optional(),
  }),
  z.object({
    provider: z.literal("gitlab"),
    type: z.literal("mine"),
    hostname: z.string().min(1).optional(),
    name: z.string().optional(),
  }),
]);

const Source = z.discriminatedUnion("provider", [
  Linear,
  z.object({
    provider: z.literal("github"),
    type: z.enum(["repo", "search"]),
    id: z.string().min(1),
    name: z.string().optional(),
  }),
  Gitlab,
]);
export type Source = z.infer<typeof Source>;

const SessionRecord = z.object({
  name: z.string().min(1),
  path: z.string().optional(),
  description: z.string().optional(),
  order: z.number().int().optional(),
  repos: z.array(z.string().min(1)).default([]),
  source: z.array(Source).default([]),
});

const File = z.object({ session: z.array(z.unknown()).default([]) });

export interface Repo {
  /** The entry as written in `repos`. */
  ref: string;
  /** The forge project path, when the entry is a slug or its checkout has a GitHub or GitLab origin. */
  slug?: string;
  host?: Host;
  /** The forge's hostname, when the entry gives one other than github.com or gitlab.com. */
  hostname?: string;
  /** The local checkout, when one exists. */
  path?: string;
}

export interface Project {
  name: string;
  description?: string;
  path?: string;
  order?: number;
  repos: Repo[];
  sources: Source[];
}

export interface Records {
  projects: Project[];
  errors: string[];
}

export interface Environment {
  home: string;
  /** Where checkouts named by slug live, as clone-repo puts them. */
  projects: string;
}

export function defaultEnvironment(env: Readonly<Record<string, string | undefined>> = process.env): Environment {
  const home = homedir();
  return { home, projects: env.PROJECTS ?? join(home, "src") };
}

/** $REX_SESSIONS names another records file, so a preview can run on fixture projects with live sources. */
export function defaultRecordsFile(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.REX_SESSIONS ?? join(homedir(), ".config", "rex", "sessions.toml");
}

export function expandHome(path: string, home: string): string {
  if (path === "~") {
    return home;
  }
  return path.startsWith("~/") ? join(home, path.slice(2)) : path;
}

function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function isPathRef(ref: string): boolean {
  return ref.startsWith("~") || ref.startsWith(".") || isAbsolute(ref);
}

/** A `repos` entry with what can be known without running anything: a slug's host and its checkout under $PROJECTS. */
export function repoFromRef(ref: string, env: Environment): Repo {
  if (isPathRef(ref)) {
    return { ref, path: canonical(expandHome(ref, env.home)) };
  }
  const forge = qualifiedForge(ref);
  const checkout = join(env.projects, forge.slug);
  return { ref, ...forge, ...(existsSync(checkout) ? { path: canonical(checkout) } : null) };
}

// A first segment with a dot is a hostname: github.com is GitHub and any other
// host is GitLab, which names a two-segment GitLab project or a self-hosted one.
function qualifiedForge(ref: string): { slug: string; host: Host; hostname?: string } {
  const [first, ...rest] = ref.split("/");
  if (!first.includes(".") || rest.length < 2) {
    return { slug: ref, host: slugHost(ref) };
  }
  const slug = rest.join("/");
  if (first === "github.com") {
    return { slug, host: "github" };
  }
  return { slug, host: "gitlab", ...(first === "gitlab.com" ? null : { hostname: first }) };
}

function describeIssues(error: z.ZodError): string {
  return error.issues.map((issue) => (issue.path.length === 0 ? issue.message : `${issue.path.join(".")}: ${issue.message}`)).join("; ");
}

function reasonOf(error: unknown): string {
  if (error instanceof z.ZodError) {
    return describeIssues(error);
  }
  return error instanceof Error ? error.message : String(error);
}

function recordName(raw: unknown, index: number): string {
  const parsed = z.object({ name: z.string() }).safeParse(raw);
  return parsed.success ? `"${parsed.data.name}"` : `#${index + 1}`;
}

/** Parse the file's text into its valid records, with each invalid one named in `errors`. */
export function parseRecords(text: string, env: Environment): Records {
  let file: z.infer<typeof File>;
  try {
    file = File.parse(Bun.TOML.parse(text));
  } catch (error) {
    return { projects: [], errors: [`malformed sessions file: ${reasonOf(error)}`] };
  }
  const projects: Project[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const [index, raw] of file.session.entries()) {
    const parsed = SessionRecord.safeParse(raw);
    if (!parsed.success) {
      errors.push(`session ${recordName(raw, index)}: ${describeIssues(parsed.error)}`);
      continue;
    }
    const { name, path, description, order, repos, source } = parsed.data;
    if (seen.has(name)) {
      errors.push(`session "${name}": duplicate name, keeping the first`);
      continue;
    }
    seen.add(name);
    projects.push({
      name,
      ...(description === undefined ? null : { description }),
      ...(path === undefined ? null : { path: canonical(expandHome(path, env.home)) }),
      ...(order === undefined ? null : { order }),
      repos: repos.map((ref) => repoFromRef(ref, env)),
      sources: source,
    });
  }
  return { projects, errors };
}

export async function loadRecords(file: string, env: Environment): Promise<Records> {
  const handle = Bun.file(file);
  if (!(await handle.exists())) {
    return { projects: [], errors: [] };
  }
  return parseRecords(await handle.text(), env);
}

/** Where a directory sits: its own path, and the main checkout and forge slug of the repository holding it. */
export interface Location {
  dir: string;
  root?: string;
  slug?: string;
}

export type Match = "repo" | "path";

function within(dir: string, parent: string): boolean {
  return dir === parent || dir.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

function repoMatches(repo: Repo, at: Location): boolean {
  if (repo.path !== undefined && (repo.path === at.root || within(at.dir, repo.path))) {
    return true;
  }
  return repo.slug !== undefined && at.slug !== undefined && repo.slug.toLowerCase() === at.slug.toLowerCase();
}

/** The first project whose repos hold a location, else the one with the deepest `path` containing it. */
export function ownerOf(projects: readonly Project[], at: Location): { project: Project; match: Match } | undefined {
  const byRepo = projects.find((p) => p.repos.some((repo) => repoMatches(repo, at)));
  if (byRepo !== undefined) {
    return { project: byRepo, match: "repo" };
  }
  const byPath = projects
    .filter((p) => p.path !== undefined && within(at.dir, p.path))
    .toSorted((a, b) => (b.path?.length ?? 0) - (a.path?.length ?? 0))[0];
  return byPath === undefined ? undefined : { project: byPath, match: "path" };
}

export { canonical };
