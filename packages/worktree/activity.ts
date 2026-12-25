// The tip commit is main's for a checkout with no commits of its own, and
// uncommitted edits leave no commit, so three times are read. A lock adds a
// fourth, since locking a finished tree asks for it to stay.

import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { capture, nowSeconds, worktreeAgeSecs } from "#worktree/state";
import type { Worktree } from "#worktree/state";

// How long a lock keeps a landed worktree after its last activity. The pruner
// releases one after this, and the audit allows it one more nightly run.
export const LOCK_IDLE = 3 * 86_400;

// Seconds since the worktree's newest activity. Undefined when no time can be
// read. A tree known to be clean skips `git status`, having no edits to date.
export async function idleSecs(
  worktree: Pick<Worktree, "path" | "timestamp"> & { clean?: boolean; lock?: string },
): Promise<number | undefined> {
  const now = nowSeconds();
  const age = await worktreeAgeSecs(worktree.path);
  const times = [
    worktree.timestamp > 0 ? worktree.timestamp : undefined,
    age === undefined ? undefined : now - age,
    worktree.clean === true ? undefined : await newestChange(worktree.path),
    worktree.lock === undefined ? undefined : await lockedSeconds(worktree.path),
  ].filter((time): time is number => time !== undefined);

  if (times.length === 0) {
    return undefined;
  }
  return Math.max(0, now - Math.max(...times));
}

// When the worktree was locked, undefined when it is not.
export async function lockedSeconds(path: string): Promise<number | undefined> {
  const gitdir = await capture(["git", "-C", path, "rev-parse", "--absolute-git-dir"]);
  return gitdir === "" ? undefined : modifiedSeconds(join(gitdir, "locked"));
}

// Whether a process is working inside the tree, judged by its working directory.
// Undefined when lsof cannot say, which no caller may read as empty.
export async function occupied(path: string): Promise<boolean | undefined> {
  const captured = await capture(["lsof", "-w", "-a", "-d", "cwd", "-F", "n"]);
  if (captured === "") {
    return undefined;
  }
  const root = resolved(path);
  return captured.split("\n").some((line) => line === `n${root}` || line.startsWith(`n${root}/`));
}

// lsof reports real paths, and macOS reaches /var and /tmp through a link.
function resolved(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

// Every untracked file is listed, since a directory's mtime misses edits to
// files already inside it. `--no-optional-locks` keeps status from rewriting
// the index of a tree someone may be working in.
export async function newestChange(path: string): Promise<number | undefined> {
  const captured = await capture([
    "git",
    "--no-optional-locks",
    "-C",
    path,
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
  ]);

  let newest: number | undefined;
  for (const changed of statusPaths(captured)) {
    const modified = changedSeconds(path, changed);
    if (modified !== undefined && (newest === undefined || modified > newest)) {
      newest = modified;
    }
  }
  return newest;
}

// Each -z entry is "XY PATH", and a rename or copy follows it with the path it
// came from, which no longer exists in the tree.
export function statusPaths(captured: string): string[] {
  const fields = captured.split("\0");
  const paths: string[] = [];
  for (let index = 0; index < fields.length; index += 1) {
    const entry = fields[index];
    if (entry.length < 4) {
      continue;
    }
    paths.push(entry.slice(3));
    if (/[RC]/.test(entry.slice(0, 2))) {
      index += 1;
    }
  }
  return paths;
}

// A deleted path has nothing to stat, so the nearest directory still holding it
// stands in, since removing an entry updates its parent's mtime.
function changedSeconds(root: string, changed: string): number | undefined {
  let relative = changed.replace(/\/$/, "");
  for (;;) {
    const modified = modifiedSeconds(join(root, relative));
    if (modified !== undefined || relative === "") {
      return modified;
    }
    relative = relative.includes("/") ? relative.slice(0, relative.lastIndexOf("/")) : "";
  }
}

function modifiedSeconds(path: string): number | undefined {
  try {
    return Math.floor(lstatSync(path).mtimeMs / 1000);
  } catch {
    return undefined;
  }
}
