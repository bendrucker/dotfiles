// The worktree facts bin/wt-prune, bin/wt-prune-audit and bin/wt-orphans read:
// how old a checkout is, what the forge says about its branch, which branch the
// repo treats as its default, and what `wt list` reports about the tree. The
// scripts decide what to remove from these, and the audit exists to catch the
// pruner missing something, so a disagreement between them about a fact would
// read as drift in the pruner.

import { statSync } from "node:fs";
import { join } from "node:path";
import { $ } from "bun";
import { z } from "zod";
import { parseRemote } from "#forges";
import { isJsonObject } from "#json";
import { text } from "#worktree/forge";

// `wt step prune` refuses to remove a worktree younger than this, because a
// worktree just branched off main points at main's commit and so reads as
// integrated before any work happens in it. Named rather than left to
// worktrunk's default: the audit models the same deferral, and an oracle that
// does not report every worktree created since the last run as drift.
export const MIN_AGE_DEFAULT = "1d";

export function minAge(): string {
  // An empty override is no override. Nothing exports this, so `wt step prune`
  // sees it only through the flag bin/wt-prune passes.
  return process.env.WT_PRUNE_MIN_AGE || MIN_AGE_DEFAULT;
}

// A month is 30 days and a year 365, not calendar arithmetic. These durations
// name an age threshold, where a fixed span is the whole point and a boundary
// that moves with the month would make two runs disagree about the same
// worktree.
const UNIT_SECONDS: Record<string, number> = {
  h: 3600,
  d: 86_400,
  w: 604_800,
  mo: 2_592_000,
  y: 31_536_000,
};

const DURATION = /^([0-9]+)(h|d|w|mo|y)$/;

// Convert a duration like 2w / 30d / 1mo into seconds. Undefined on a spec it
// does not understand, which callers treat as a reason to stop rather than to
// guess: a silently wrong threshold either buries drift or removes work early.
export function parseDuration(spec: string): number | undefined {
  const match = DURATION.exec(spec);
  if (match === null) {
    return undefined;
  }
  return Number(match[1]) * UNIT_SECONDS[match[2]];
}

// Seconds since a worktree was created, on the same clock worktrunk's --min-age
// guard uses: the birth time of the per-worktree git dir, falling back to the
// mtime of the commondir file inside it. Both steps mirror worktrunk's own
// worktree_age (src/commands/step/prune.rs), so the two agree about which
// worktrees are too young to touch. Filesystems that record no birth time
// report 0, which is why the commondir fallback carries them.
//
// Undefined only when the path is gone or neither clock reads, and callers
// treat that as "old enough", matching worktrunk's handling of an age it cannot
// resolve.
//
// `wt list` carries only the tip commit's timestamp, which is main's tip for a
// worktree that has no commits of its own. Age derived from it says nothing
// about when the worktree appeared.
export async function worktreeAgeSecs(worktreePath: string): Promise<number | undefined> {
  const gitdir = await capture(["git", "-C", worktreePath, "rev-parse", "--absolute-git-dir"]);
  if (gitdir === "") {
    return undefined;
  }

  const created = birthSeconds(gitdir) ?? modifiedSeconds(join(gitdir, "commondir"));
  if (created === undefined) {
    return undefined;
  }
  return nowSeconds() - created;
}

// Seconds since a path itself appeared, on the same clock as above. An orphaned
// worktree has no git dir left to date it by, so the directory is all there is
// to read. Its mtime is when the removal that stranded it gave up rather than
// when it was created, which is why birth time leads here too.
export function pathAgeSecs(path: string): number | undefined {
  const created = birthSeconds(path) ?? modifiedSeconds(path);
  if (created === undefined) {
    return undefined;
  }
  return nowSeconds() - created;
}

function birthSeconds(path: string): number | undefined {
  const born = stat(path)?.birthtimeMs;
  // A filesystem that records no birth time reports zero, and the commondir
  // mtime is what carries it.
  return born !== undefined && born > 0 ? Math.floor(born / 1000) : undefined;
}

function modifiedSeconds(path: string): number | undefined {
  const modified = stat(path)?.mtimeMs;
  return modified !== undefined && modified > 0 ? Math.floor(modified / 1000) : undefined;
}

// The repo's default branch, empty when even worktrunk cannot name one.
//
// No prune pass can remove a linked worktree holding it: `wt step prune` skips
// the default branch, it has no PR of its own, and `wt remove` refuses it
// outright, since removing the checkout deletes the branch and force-delete is
// the only override. The pruner and the audit both gate on this name to stay
// out of a removal that cannot succeed.
//
// Asking worktrunk rather than reading git config is what makes the two agree:
// the same resolution guards `wt remove`, and it detects and caches on a miss
// instead of reporting nothing in a clone that has never been pruned.
export async function defaultBranch(): Promise<string> {
  return await capture(["wt", "config", "state", "default-branch", "get"]);
}

// The host of the origin remote, which decides whether gh or glab answers for
// this repo's branches. Empty when there is no origin, which routes to gh.
//
// Read from what .git/config holds, never through `git remote get-url`: that
// resolves url.<base>.insteadOf rewrites, so an org-wide rule can report a host
// the config never named, and a survivor routed to the wrong forge CLI comes
// back with no state and is deferred forever.
export async function remoteHost(): Promise<string> {
  const url = await capture(["git", "config", "--get", "remote.origin.url"]);
  // Drop any user@ prefix and any scheme, then keep everything up to the first
  // : or /, so git@github.com:o/r.git and https://github.com/o/r.git both name
  // github.com.
  const bare = url.replace(/^[^@]*@/, "").replace(/^https?:\/\//, "");
  return bare.split(/[:/]/)[0] ?? "";
}

export interface PullRequest {
  state: string;
  number: string;
  // The tip commit the forge holds for it.
  head?: string;
}

// What prState answers when the forge could not say: an absent CLI, an expired
// token, or no network. Distinct from undefined, which the forge confirmed.
export const UNKNOWN = "UNKNOWN";

// The exact PR/MR state for a branch on the forge, undefined when the forge
// confirms the branch has none. glab mirrors gh, with the newest MR winning.
export async function prState(branch: string, host: string): Promise<PullRequest | undefined> {
  return host.includes("gitlab") ? mergeRequest(branch) : pullRequest(branch);
}

async function pullRequest(branch: string): Promise<PullRequest | undefined> {
  // The extraction stays in gh's own --jq rather than moving here: gh answers
  // in one tab-separated line. A branch with no PR exits nonzero and says so on
  // stderr, and any other failure leaves the state unknown.
  const run = await $`${[
    "gh",
    "pr",
    "view",
    branch,
    "--json",
    "state,number,headRefOid",
    "--jq",
    String.raw`"\(.state)\t\(.number)\t\(.headRefOid)"`,
  ]} < /dev/null`
    .nothrow()
    .quiet();
  if (run.exitCode !== 0) {
    return /no pull requests found/i.test(run.stderr.toString()) ? forkPullRequest(branch) : { state: UNKNOWN, number: "" };
  }
  const captured = run.stdout.toString().trim();
  if (captured === "") {
    return { state: UNKNOWN, number: "" };
  }

  const [state, number, head] = captured.split("\t");
  return { state, number: number ?? "", ...(head ? { head } : null) };
}

// `gh pr view` misses a PR opened from a fork unless the branch is configured to
// track it. A listing by name also returns strangers' branches, so the PR counts
// only when its head sits in a repo this clone has as a remote.
async function forkPullRequest(branch: string): Promise<PullRequest | undefined> {
  const urls = await capture(["git", "config", "--get-regexp", String.raw`^remote\..*\.url$`]);
  const owners = urls.split("\n").map((line) => parseRemote(line.slice(line.indexOf(" ") + 1))?.slug.split("/")[0].toLowerCase());
  if (owners.length < 2) {
    return undefined;
  }
  const run = await $`${[
    "gh",
    "pr",
    "list",
    "--head",
    branch,
    "--state",
    "all",
    "--json",
    "state,number,headRefOid,headRepositoryOwner",
    "--jq",
    String.raw`.[] | "\(.state)\t\(.number)\t\(.headRefOid)\t\(.headRepositoryOwner.login)"`,
  ]} < /dev/null`
    .nothrow()
    .quiet();
  if (run.exitCode !== 0) {
    return { state: UNKNOWN, number: "" };
  }
  const rows = run.stdout.toString().trim().split("\n").map((line) => line.split("\t"));
  const own = rows.find((row) => owners.includes((row[3] ?? "").toLowerCase()));
  return own && { state: own[0], number: own[1], head: own[2] };
}

async function mergeRequest(branch: string): Promise<PullRequest | undefined> {
  // `mr list` has no --state flag, and glab exits on any flag it does not know,
  // so every MR state comes from --all.
  const captured = await capture([
    "glab",
    "mr",
    "list",
    "--source-branch",
    branch,
    "--all",
    "--output",
    "json",
  ]);
  const unknown = { state: UNKNOWN, number: "" };
  if (captured === "") {
    return unknown;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(captured);
  } catch {
    return unknown;
  }
  if (!Array.isArray(parsed)) {
    return unknown;
  }
  // An empty list is the forge confirming there is no MR.
  if (parsed.length === 0) {
    return undefined;
  }

  const newest = parsed[0];
  if (!isJsonObject(newest)) {
    return unknown;
  }

  const state = text(newest.state).toUpperCase();
  // GitLab's own word for an open MR, spelled the way the rest of this reads
  // it, so one classifier covers both forges.
  const head = text(newest.sha);
  return { state: state === "OPENED" ? "OPEN" : state, number: scalar(newest.iid), ...(head === "" ? null : { head }) };
}

// Whether every commit in a checkout also exists off this machine: on a
// remote-tracking branch, or as the tip a PR holds. The second covers a push to
// a bare URL, which updates no tracking branch.
export async function backedUp(path: string, heads: string[]): Promise<boolean> {
  const tip = await capture(["git", "-C", path, "rev-parse", "--verify", "-q", "HEAD"]);
  if (tip === "") {
    return false;
  }
  return heads.includes(tip) || (await capture(["git", "-C", path, "rev-list", "--count", tip, "--not", "--remotes"])) === "0";
}

const DIRT = ["staged", "modified", "untracked", "renamed", "deleted", "conflicted"] as const;

export interface Worktree {
  kind: string;
  branch: string;
  path: string;
  isMain: boolean;
  isCurrent: boolean;
  // The tip commit's timestamp, which is main's tip for a worktree that has no
  // commits of its own. See worktreeAgeSecs for what this is not.
  timestamp: number;
  clean: boolean;
  onRemote: boolean;
  mainState: string;
  // The reason given to `git worktree lock`, empty when it gave none, and
  // undefined when the tree is not locked.
  lock: string | undefined;
}

// What `wt list` says when it has already resolved the work into the default
// branch. "empty" is a clean worktree carrying no commits of its own. Its dirty
// twin, "same_commit", is left out, but "integrated" says nothing about the
// tree, so a caller also checks that it is clean.
export const INTEGRATED = new Set(["empty", "integrated"]);

// `wt list --format=json` schema 2.
const Item = z.object({
  branch: z.string().nullable(),
  head: z.object({ committed_at: z.string().nullable() }).nullish(),
  worktree: z
    .object({
      path: z.string(),
      main: z.boolean(),
      current: z.boolean(),
      locked: z.object({ reason: z.string().nullish() }).nullish(),
      changes: z
        .object({
          staged: z.boolean(),
          modified: z.boolean(),
          untracked: z.boolean(),
          renamed: z.boolean(),
          deleted: z.boolean(),
          conflicted: z.boolean().nullish(),
        })
        .nullish(),
    })
    .optional(),
  upstream: z.object({ ahead: z.number() }).nullish(),
  display: z.object({ state: z.string().optional() }).optional(),
});

const Listing = z.object({ schema: z.literal(2), items: z.array(Item) });

// Undefined only when wt printed nothing, as it does when worktrunk is not
// installed.
export async function listWorktrees(): Promise<Worktree[] | undefined> {
  const captured = await capture(["wt", "list", "--format=json"]);
  if (captured === "") {
    return undefined;
  }
  return readWorktrees(captured);
}

// Throws on output it cannot read. A worktrunk format change then fails the run
// instead of reading as a repo with no worktrees.
export function readWorktrees(captured: string): Worktree[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(captured);
  } catch (error) {
    throw new Error(`unexpected \`wt list --format=json\` output:\n${String(error)}`, { cause: error });
  }
  const result = Listing.safeParse(parsed);
  if (!result.success) {
    throw new Error(`unexpected \`wt list --format=json\` output:\n${z.prettifyError(result.error)}`);
  }
  return result.data.items.map(toWorktree);
}

function toWorktree(item: z.infer<typeof Item>): Worktree {
  const committed = item.head?.committed_at;
  const changes = item.worktree?.changes;

  return {
    kind: item.worktree === undefined ? "branch" : "worktree",
    branch: item.branch ?? "",
    path: item.worktree?.path ?? "",
    isMain: item.worktree?.main === true,
    isCurrent: item.worktree?.current === true,
    timestamp: committed == null ? 0 : Math.floor(Date.parse(committed) / 1000),
    // Null means wt could not read the tree or its conflicts, which must not pass for clean.
    clean: changes != null && changes.conflicted !== null && !DIRT.some((field) => changes[field] === true),
    // No upstream reads as not backed up: the tip is only recoverable when the
    // remote has every commit.
    onRemote: item.upstream?.ahead === 0,
    mainState: item.display?.state ?? "",
    lock: item.worktree?.locked == null ? undefined : (item.worktree.locked.reason ?? ""),
  };
}

// Whether another linked worktree that is still on disk sits inside this one.
// Removing the outer tree would delete the inner one's files with it.
export function holdsWorktrees(worktree: Worktree, worktrees: Worktree[], gone = new Set<string>()): boolean {
  const prefix = `${worktree.path}/`;
  return worktrees.some(
    (other) => other.kind === "worktree" && other.path.startsWith(prefix) && !gone.has(other.path),
  );
}

export function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

// stdin is closed so a prompting command cannot eat what the caller is reading.
//
// A binary that is not installed yields an empty string: every caller was written to
// degrade to doing nothing when its forge CLI or worktrunk is absent, and a
// prune that aborts is worse than one that removes nothing.
export async function capture(cmd: string[]): Promise<string> {
  const run = await $`${cmd} < /dev/null`.nothrow().quiet();
  return run.stdout.toString().replace(/\n+$/, "");
}

function stat(path: string) {
  try {
    return statSync(path);
  } catch {
    return undefined;
  }
}


function scalar(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    return String(value);
  }
  return "";
}
