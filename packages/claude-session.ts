// An interactive Claude Code session as its own record describes it.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import { isJsonObject } from "#json";

// How long a session sits idle before it is closed.
export const QUIET = 86_400;

// The pid and session id, or the start of one, that a record has to match.
export interface Session {
  pid: number;
  id: string;
}

// Seconds a session has been idle. One that is busy, or whose record cannot be
// read, has been idle for none.
export function idleFor({ pid, id }: Session): number {
  try {
    const path = join(process.env.HOME || homedir(), ".claude", "sessions", `${pid}.json`);
    const record: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!isJsonObject(record) || record.status !== "idle" || !String(record.sessionId).startsWith(id)) {
      return 0;
    }
    return typeof record.statusUpdatedAt === "number" ? (Date.now() - record.statusUpdatedAt) / 1000 : 0;
  } catch {
    return 0;
  }
}

// Claude Code has no command to end one. On SIGTERM it runs its SessionEnd hooks
// and stays resumable. Idleness is read again, since choosing what to close can
// take a while.
export function endSession(session: Session): boolean {
  try {
    return idleFor(session) >= QUIET && process.kill(session.pid, "SIGTERM");
  } catch {
    return false;
  }
}

// Whether a tree has no uncommitted change and no commit that is on no remote.
export async function isSaved(path: string): Promise<boolean> {
  const git = ["git", "--no-optional-locks", "-C", path];
  const only = await $`${git} status --porcelain && ${git} rev-list -1 HEAD --not --remotes`.nothrow().quiet();
  return only.exitCode === 0 && only.stdout.length === 0;
}
