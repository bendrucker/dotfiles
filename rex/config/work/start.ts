// New Agent: an agent started on a task, in a worktree for it, with its link to the task in the ledger.

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { addDirs, agentId, launchCommand } from "../../../bin/claude-launch";
import { output } from "#rex-project/exec";
import type { Exec } from "#rex-project/exec";
import { repoFromRef } from "#rex-project/records";
import type { Environment, Project, Repo } from "#rex-project/records";
import { worktreesSection } from "#rex-project/sections";
import type { Pane } from "#rex-claude/sessions";
import type { Task } from "./board";
import { claim } from "./ledger";

/** Each external call gets this long: a clone or a worktree's setup hooks can take a while. */
export const START_TIMEOUT_MS = 90_000;

// Words of the title a branch keeps, after its key.
const BRANCH_WORDS = 5;
const BRANCH_LIMIT = 60;
const LABEL_LIMIT = 48;

function slug(text: string, words: number): string {
  return text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter((word) => word !== "")
    .slice(0, words)
    .join("-");
}

// The part of a task's key a branch starts with: a tracker key like ENG-123 whole, a forge issue's number, and
// nothing for a key that is opaque, like a Things id.
function keyPart(task: Task): string {
  if (/^[A-Z][A-Z0-9]*-\d+$/.test(task.id)) {
    return task.id.toLowerCase();
  }
  return /[#!](\d+)$/.exec(task.id)?.[1] ?? "";
}

/** The branch a task's agent works on: a PR's or MR's head branch, else the key and the start of the title. */
export function branchFor(task: Task): string {
  if (task.branch !== undefined && task.branch !== "") {
    return task.branch;
  }
  const key = keyPart(task);
  // Without a key, a piece of the opaque id keeps two to-dos with the same first words on their own branches.
  const tail = key === "" ? slug(task.id, 1).slice(0, 4) : "";
  const name = [key, slug(task.title, BRANCH_WORDS)].filter((part) => part !== "").join("-");
  const cut = name.length <= BRANCH_LIMIT ? name : name.slice(0, BRANCH_LIMIT).replace(/-[^-]*$/, "");
  return [cut === "" ? "task" : cut, tail].filter((part) => part !== "").join("-");
}

// A to-do has no key: its ref is the area a list shows beside it, and its id is opaque.
function shownKey(task: Task): string {
  return task.kind === "task" ? "" : (task.ref ?? task.id);
}

/** The pane label that says which task an agent works on, like `ENG-123 Refactor auth`. */
export function labelFor(task: Task): string {
  const label = [shownKey(task), task.title].filter((part) => part !== "").join(" ");
  return label.length <= LABEL_LIMIT ? label : `${label.slice(0, LABEL_LIMIT - 1).trimEnd()}…`;
}

/** The agent's first prompt, which names the task the way its source does. */
export function promptFor(task: Task): string {
  const key = shownKey(task);
  return `Work on ${key === "" ? "this task" : key}: ${task.title}\n\n${task.url}`;
}

/** Where an agent on the task starts: a repository to make a worktree in, or a plain directory. */
export type Target = { repo: Repo; clone?: string } | { dir: string };

function sameSlug(a: string | undefined, b: string): boolean {
  return a !== undefined && a.toLowerCase() === b.toLowerCase();
}

// What clone-repo takes for a task's repo: its URL on the task's host. clone-repo reads owner and name only, so a
// GitLab subgroup can't be cloned this way, and a self-hosted forge clones only where clone-repo supports its host.
function cloneRef(task: Task, slugPath: string): string | undefined {
  if (slugPath.split("/").length !== 2) {
    return undefined;
  }
  try {
    return `https://${new URL(task.url).host}/${slugPath}`;
  } catch {
    return undefined;
  }
}

/** The checkouts a person picks among for a task without a repo of its own, or none when there is no choice to make. */
export function repoChoices(task: Task, project: Project | undefined): string[] {
  const local = task.repo === undefined ? (project?.repos ?? []).filter((repo) => repo.path !== undefined) : [];
  return local.length < 2 ? [] : local.map((repo) => repo.ref);
}

// A task's own repo: the project's checkout of it, then $PROJECTS, then a clone.
function ownRepo(task: Task, slugPath: string, project: Project | undefined, env: Environment): Target {
  const own = project?.repos.find((repo) => sameSlug(repo.slug, slugPath));
  if (own?.path !== undefined) {
    return { repo: own };
  }
  const repo = repoFromRef(slugPath, env);
  if (repo.path !== undefined) {
    return { repo };
  }
  const clone = cloneRef(task, slugPath);
  if (clone === undefined) {
    throw new Error(`no checkout of ${slugPath}: clone it to $PROJECTS/${slugPath}`);
  }
  return { repo, clone };
}

// For a task without a repo: the one asked for, else the project's first with a checkout, else the project's path.
function projectRepo(task: Task, project: Project | undefined, wanted: string | undefined): Target {
  const name = project?.name ?? "its project";
  const repos = project?.repos ?? [];
  if (wanted !== undefined && wanted !== "") {
    const repo = repos.find((r) => r.ref === wanted || sameSlug(r.slug, wanted));
    if (repo === undefined) {
      throw new Error(`${wanted} is not one of ${name}'s repos`);
    }
    return { repo };
  }
  const local = repos.find((repo) => repo.path !== undefined);
  if (local !== undefined) {
    return { repo: local };
  }
  if (repos.length > 0) {
    throw new Error(`none of ${name}'s repos has a checkout: clone ${repos[0]?.ref}`);
  }
  if (project?.path !== undefined && existsSync(project.path)) {
    return { dir: project.path };
  }
  throw new Error(`${task.id} has no repo: add repos or a path to ${name} in sessions.toml`);
}

/** Where to start an agent on the task. `wanted` picks one of the project's repos for a task without its own. */
export function targetFor(task: Task, project: Project | undefined, env: Environment, wanted?: string): Target {
  return task.repo === undefined ? projectRepo(task, project, wanted) : ownRepo(task, task.repo, project, env);
}

/**
 * Where a checkout's linked worktrees are, by branch. The main checkout is left out: an agent never starts there,
 * and a fork PR from a branch named main would otherwise match it.
 */
async function worktrees(exec: Exec, repo: Repo, path: string): Promise<Map<string, string>> {
  const section = await worktreesSection(exec, [{ ...repo, path }]);
  if (section.errors.length > 0) {
    throw new Error(section.errors.map((e) => e.message).join("; "));
  }
  return new Map(section.data.flatMap((w) => (w.branch === null || w.main ? [] : [[w.branch, w.path] as const])));
}

async function hasBranch(exec: Exec, path: string, branch: string): Promise<boolean> {
  const result = await exec(["git", "-C", path, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).catch(() => undefined);
  return result?.code === 0;
}

async function isCheckout(exec: Exec, dir: string): Promise<boolean> {
  const result = await exec(["git", "-C", dir, "rev-parse", "--is-inside-work-tree"]).catch(() => undefined);
  return result?.code === 0 && result.stdout.trim() === "true";
}

// A PR or MR is checked out by URL, which wt resolves to its head branch, a fork's included. Anything else gets a
// new branch from the default branch, or its branch when one is left from a removed worktree.
async function switchArgv(exec: Exec, path: string, task: Task, branch: string): Promise<string[]> {
  if (task.kind === "pr" || task.kind === "mr") {
    return ["wt", "-C", path, "switch", task.url];
  }
  const create = (await hasBranch(exec, path, branch)) ? [] : ["--create"];
  return ["wt", "-C", path, "switch", ...create, branch];
}

/** The directory the agent starts in: the task's worktree, made when it has none. */
export async function workdir(exec: Exec, task: Task, target: Target): Promise<string> {
  if ("dir" in target) {
    if (!(await isCheckout(exec, target.dir))) {
      return target.dir;
    }
    return workdir(exec, task, { repo: { ref: target.dir, path: target.dir } });
  }
  const { repo, clone } = target;
  const path = repo.path ?? (clone === undefined ? undefined : (await output(exec, ["clone-repo", clone])).trim());
  if (path === undefined || path === "") {
    throw new Error(`no checkout of ${repo.ref}`);
  }
  const branch = branchFor(task);
  const before = await worktrees(exec, repo, path);
  const existing = before.get(branch);
  if (existing !== undefined) {
    return existing;
  }
  await output(exec, await switchArgv(exec, path, task, branch));
  const after = await worktrees(exec, repo, path);
  const made = after.get(branch) ?? [...after.entries()].find(([name]) => !before.has(name))?.[1];
  if (made === undefined) {
    throw new Error(`wt switch made no worktree for ${branch} in ${path}`);
  }
  return made;
}

/** The interactive agent's command, which starts under a session id chosen here so the ledger can name it first. */
export function agentArgv(task: Task, session: string): string[] {
  return ["claude", "--session-id", session, "--name", branchFor(task), promptFor(task)];
}

/** `rex split` opening the agent to the right of the pane, labeled with its task. */
export function splitArgv(task: Task, beside: Pane, dir: string, session: string): string[] {
  return [
    "rex", "split", "-s", beside.session, "-b", beside.block, "--split=right", "-c", dir,
    "--label", labelFor(task), "--focus", "--json", "--", ...agentArgv(task, session),
  ];
}

/** `rex window new` opening the agent in a tab of the pane's Rex session, named for its task. */
export function tabArgv(task: Task, beside: Pane, dir: string, session: string): string[] {
  return ["rex", "window", "new", "-s", beside.session, labelFor(task), "-c", dir, "--json", "--", ...agentArgv(task, session)];
}

/**
 * An interactive agent beside the pane: a split to its right, or a new tab when the pane floats, since a split
 * there would squeeze the agent into the float. Returns the Claude session id it runs under.
 */
export async function startBeside(exec: Exec, task: Task, beside: Pane, dir: string): Promise<string> {
  const session = randomUUID();
  await output(exec, (beside.floating === true ? tabArgv : splitArgv)(task, beside, dir, session));
  return session;
}

// Exec takes no working directory, so the command changes into it through sh.
function inDir(dir: string): string[] {
  return ["/bin/sh", "-c", 'cd -- "$1" && shift && exec "$@"', "sh", dir];
}

/** A background agent dispatched as claude-launch does. Returns the id `claude --bg` prints. */
export async function startInBackground(exec: Exec, task: Task, dir: string, env: Readonly<Record<string, string | undefined>> = process.env): Promise<string> {
  const argv = launchCommand({ slug: branchFor(task), permission: "", model: "", addDirs: addDirs(env.CLAUDE_AGENTS_ADD_DIR), prompt: promptFor(task) });
  const id = agentId(await output(exec, [...inDir(dir), ...argv]));
  if (id === "") {
    throw new Error("claude --bg printed no agent id");
  }
  return id;
}

/** Label the pane with the task it works on. A failure leaves the link alone, so it is returned as a warning. */
export async function labelPane(exec: Exec, task: Task, pane: Pane): Promise<string | undefined> {
  const result = await exec(["rex", "block", "rename", "-s", pane.session, pane.block, labelFor(task)]).catch((error: unknown) => ({
    code: 1,
    stdout: "",
    stderr: error instanceof Error ? error.message : String(error),
  }));
  return result.code === 0 ? undefined : `couldn't label the pane: ${result.stderr.trim() || `rex exited ${result.code}`}`;
}

export interface StartOptions {
  /** Dispatch `claude --bg` instead of opening a split. */
  background: boolean;
  /** One of the project's repos, for a task without its own. */
  repo?: string;
  /** The block to open the split beside. */
  beside?: string;
  environment: Environment;
  /** The ledger file the link is recorded in. */
  ledger: string;
}

export interface Started {
  task: string;
  /** The Claude session id, or the background id `claude --bg` printed. */
  agent: string;
  dir: string;
}

/** What starting an agent reads from a load. */
export interface Context {
  projects: Project[];
  panes: Pane[];
}

/** Start an agent on the task and record its link in the ledger. */
export async function start(exec: Exec, context: Context, task: Task, options: StartOptions): Promise<Started> {
  const pane = options.background ? undefined : context.panes.find((p) => p.block === options.beside);
  if (!options.background && pane === undefined) {
    throw new Error(options.beside === undefined || options.beside === "" ? "a new agent opens beside a pane: pass block=, or start it in the background" : `no Rex pane ${options.beside} to open the agent beside`);
  }
  const project = context.projects.find((p) => p.name === task.project);
  const dir = await workdir(exec, task, targetFor(task, project, options.environment, options.repo));
  const agent = pane === undefined ? await startInBackground(exec, task, dir) : await startBeside(exec, task, pane, dir);
  // No pruning: the listing is from before a clone or wt switch that can take minutes, and may have failed.
  await claim(options.ledger, `claude:${agent}`, task.url);
  return { task: task.url, agent, dir };
}
